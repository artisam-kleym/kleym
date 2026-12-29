/**
 * Verification for the reconciliation acceptance criteria on #12. Real Postgres.
 *
 * The ledger reads are INJECTED. That is the whole point rather than a
 * convenience: reconciliation's job is to disagree with the database, so a
 * check that passes whenever Horizon is unreachable proves nothing — which is
 * the false-pass #31's review caught in exactly this shape.
 *
 * Run: pnpm verify:reconcile
 */
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import Decimal from 'decimal.js'
import { applyEnvPlaceholders } from '../tests/env-placeholders'
import { personalOrg } from '../tests/fixtures/tenant'

applyEnvPlaceholders()

const { prisma } = await import('../src/lib/db/client')
const { readDisposal } = await import('../src/lib/api/reconcile')
const { reconcileJobs, requestReconcile } = await import('../src/lib/queue/maintenance')
const { memoryPassCursor } = await import('../src/lib/queue/pass-cursor')
const { lastPassReports } = await import('../src/lib/queue/pass-report')
const { reconcileCampaign, reconcileAll, sweepExpired, openFindings, findingsValue } = await import(
  '../src/lib/api/reconcile'
)
const { outstandingLinks } = await import('../src/lib/api/suspend')
const { loadDashboard } = await import('../src/lib/api/dashboard')
const { loadOutstanding } = await import('../src/lib/api/outstanding')
const { settleReclaimStatus } = await import('../src/lib/api/reclaim')
const { revalueUnpriced } = await import('../src/lib/api/valuations')

/** The valuation pass without a network: every row stays unpriced. */
const unpriced = { rateAt: async () => ({ rate: null, source: 'unavailable', window: null }) }

let failures = 0
const check = (name: string, pass: boolean, detail = ''): void => {
  if (pass) console.log(`  PASS  ${name}`)
  else {
    failures += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

type LinkStatus = 'PENDING' | 'ACTIVE' | 'CLAIMED' | 'EXPIRED' | 'RECLAIMED' | 'FAILED'

interface Fixture {
  campaignId: string
  senderPublicKey: string
  links: { id: string; balanceId: string; key: string }[]
}

async function fixture(
  statuses: LinkStatus[],
  opts: { expiresAt?: Date; campaignStatus?: 'ACTIVE' | 'PARTIAL' | 'CREATING' | 'EXPIRED' } = {},
): Promise<Fixture> {
  const user = await prisma.user.create({
    data: { username: `recon-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' },
    select: { id: true },
  })
  const sender = Keypair.random().publicKey()
  const campaign = await prisma.campaign.create({
    data: {
      userId: user.id,
      organizationId: await personalOrg(prisma, user.id),
      name: 'verify-reconcile',
      network: 'testnet',
      senderPublicKey: sender,
      assetCode: 'XLM',
      amountPerLink: '2.5000000',
      linkCount: statuses.length,
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 30 * 86_400_000),
      status: opts.campaignStatus ?? 'ACTIVE',
    },
    select: { id: true },
  })

  const links = []
  for (const status of statuses) {
    const key = Keypair.random().publicKey()
    const balanceId = `00000000${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 72)
    const row = await prisma.claimLink.create({
      data: { campaignId: campaign.id, ephemeralPublicKey: key, amount: '2.5000000', status, balanceId },
      select: { id: true },
    })
    links.push({ id: row.id, balanceId, key })
  }

  return { campaignId: campaign.id, senderPublicKey: sender, links }
}

/** A ledger that still holds every listed balance. */
const holding = (ids: string[]) => async (balanceId: string) =>
  ids.includes(balanceId)
    ? { id: balanceId, asset: 'native', amount: '2.5000000', claimants: [] }
    : null

const noDisposal = async () => null
const DISPOSAL_TIME = new Date('2026-10-01T12:00:00.000Z')
const disposalBy = (claimant: string, hash = randomUUID().replace(/-/g, '')) => async () => ({
  claimant,
  transactionHash: hash,
  claimedAt: DISPOSAL_TIME,
})

async function correctsDriftTowardsTheChain(): Promise<void> {
  console.log('\n1. A link claimed on-chain but ACTIVE here is corrected')

  const f = await fixture(['ACTIVE'])
  const recipient = Keypair.random().publicKey()
  const hash = randomUUID().replace(/-/g, '')

  const report = await reconcileCampaign(f.campaignId, {
    loadBalance: holding([]), // gone from the ledger
    readDisposal: disposalBy(recipient, hash),
  })

  check('one correction reported', report.corrected === 1, JSON.stringify(report))

  const link = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true, claimedBy: true, claimTxHash: true, claimedAt: true, ledgerSettledAt: true, observedAt: true },
  })
  check('the row is CLAIMED', link.status === 'CLAIMED', link.status)
  check('with the claimant the LEDGER named', link.claimedBy === recipient, `${link.claimedBy}`)
  check('and that transaction hash', link.claimTxHash === hash, `${link.claimTxHash}`)
  check('settled time is the disposal ledger time, not reconciliation time', link.claimedAt?.getTime() === DISPOSAL_TIME.getTime())
  check('authoritative provenance is separate from the delayed observation', link.ledgerSettledAt?.getTime() === DISPOSAL_TIME.getTime() &&
    !!link.observedAt && link.observedAt.getTime() !== DISPOSAL_TIME.getTime())
  const valuation = await prisma.valuation.findUnique({ where: { linkId: f.links[0]!.id } })
  check('valuation uses the same disposal ledger time', valuation?.valuedAt.getTime() === DISPOSAL_TIME.getTime())
  check('unknown reconciliation fee is disclosed, not fabricated', valuation?.timeSource === 'ledger' && valuation.feeKnown === false)

  const findings = await openFindings()
  const mine = findings.filter((finding) => finding.link.id === f.links[0]!.id)
  check('the drift is reported', mine.length === 1 && mine[0]!.kind === 'claimed_on_chain', JSON.stringify(mine.map((m) => m.kind)))
}

async function tellsClaimFromReclaim(): Promise<void> {
  console.log('\n2. The sender taking it back is a reclaim, not a claim')

  const f = await fixture(['ACTIVE'])
  await reconcileCampaign(f.campaignId, {
    loadBalance: holding([]),
    // The campaign's OWN sender key — compared, not inferred from timing.
    readDisposal: disposalBy(f.senderPublicKey),
  })

  const link = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true, claimedBy: true },
  })
  check('the row is RECLAIMED', link.status === 'RECLAIMED', link.status)
  check('and records the sender', link.claimedBy === f.senderPublicKey)
}

async function refusesToCorrectTheCriticalCase(): Promise<void> {
  console.log('\n3. CLAIMED here but still on the ledger is reported and NOT corrected')

  const f = await fixture(['CLAIMED'])
  const before = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true },
  })

  const report = await reconcileCampaign(f.campaignId, {
    loadBalance: holding([f.links[0]!.balanceId]), // still there
    readDisposal: noDisposal,
  })

  check('one critical reported', report.critical === 1, JSON.stringify(report))
  check('nothing was corrected', report.corrected === 0, JSON.stringify(report))

  const after = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true },
  })
  check('the row is left exactly as it was', after.status === before.status, `${before.status} -> ${after.status}`)

  const findings = (await openFindings()).filter((finding) => finding.link.id === f.links[0]!.id)
  check('it is surfaced on the report', findings.length === 1, JSON.stringify(findings.map((x) => x.kind)))
  check('at error severity', findings[0]?.severity === 'error', `${findings[0]?.severity}`)
}

async function doesNotGuessMidFlight(): Promise<void> {
  console.log('\n4. A claim mid-flight is left alone rather than guessed at')

  const f = await fixture(['ACTIVE'])
  const report = await reconcileCampaign(f.campaignId, {
    // Gone from the ledger, but Horizon has not indexed the operation yet —
    // indistinguishable from "never claimed" for a few seconds.
    loadBalance: holding([]),
    readDisposal: noDisposal,
  })

  check('reported as unresolved', report.unresolved === 1, JSON.stringify(report))
  check('nothing was corrected', report.corrected === 0, JSON.stringify(report))

  const link = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true, claimedBy: true },
  })
  check('the row is still ACTIVE', link.status === 'ACTIVE', link.status)
  check('with no invented claimant', link.claimedBy === null, `${link.claimedBy}`)

  // And the next run, once indexed, settles it.
  const recipient = Keypair.random().publicKey()
  await reconcileCampaign(f.campaignId, { loadBalance: holding([]), readDisposal: disposalBy(recipient) })
  const settled = await prisma.claimLink.findUniqueOrThrow({
    where: { id: f.links[0]!.id },
    select: { status: true, claimedBy: true },
  })
  check('the next run settles it', settled.status === 'CLAIMED' && settled.claimedBy === recipient)

  const stillOpen = (await openFindings()).filter(
    (finding) => finding.link.id === f.links[0]!.id && finding.kind === 'unresolved',
  )
  check('and the unresolved finding is closed', stillOpen.length === 0, `${stillOpen.length} still open`)
}

async function isIdempotent(): Promise<void> {
  console.log('\n5. Running twice writes nothing extra and adds no noise')

  const f = await fixture(['ACTIVE', 'CLAIMED'])
  const deps = {
    loadBalance: holding([f.links[1]!.balanceId]), // link 1 gone, link 2 still there
    readDisposal: disposalBy(Keypair.random().publicKey()),
  }

  const first = await reconcileCampaign(f.campaignId, deps)
  const afterFirst = await prisma.claimLink.findMany({
    where: { campaignId: f.campaignId },
    orderBy: { id: 'asc' },
    select: { status: true, claimedBy: true, claimTxHash: true, updatedAt: true },
  })
  const findingsFirst = await prisma.reconciliationFinding.findMany({ where: { campaignId: f.campaignId } })

  const second = await reconcileCampaign(f.campaignId, deps)
  const afterSecond = await prisma.claimLink.findMany({
    where: { campaignId: f.campaignId },
    orderBy: { id: 'asc' },
    select: { status: true, claimedBy: true, claimTxHash: true, updatedAt: true },
  })
  const findingsSecond = await prisma.reconciliationFinding.findMany({ where: { campaignId: f.campaignId } })

  check('the second run corrects nothing new', second.corrected === 0, `${first.corrected} then ${second.corrected}`)
  check('the critical is still reported', second.critical === 1, JSON.stringify(second))
  check(
    'no row was written again',
    JSON.stringify(afterFirst.map((r) => r.updatedAt)) === JSON.stringify(afterSecond.map((r) => r.updatedAt)),
  )
  check(
    'no duplicate findings',
    findingsSecond.length === findingsFirst.length,
    `${findingsFirst.length} then ${findingsSecond.length}`,
  )
}

async function sweepsExpiry(): Promise<void> {
  console.log('\n6. The expiry sweep marks past-expiry links and campaigns EXPIRED')

  const past = await fixture(['ACTIVE', 'ACTIVE', 'CLAIMED', 'PENDING'], {
    expiresAt: new Date(Date.now() - 3_600_000),
  })
  const future = await fixture(['ACTIVE'])

  const report = await sweepExpired()
  check('links were expired', report.linksExpired >= 2, JSON.stringify(report))

  const rows = await prisma.claimLink.findMany({
    where: { campaignId: past.campaignId },
    select: { status: true },
  })
  const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {})
  check('the two ACTIVE links are EXPIRED', counts.EXPIRED === 2, JSON.stringify(counts))
  // A CLAIMED link is settled and a PENDING one never had a balance; expiring
  // either would send the reclaim job (#13) after money that is not there.
  check('the CLAIMED link is untouched', counts.CLAIMED === 1, JSON.stringify(counts))
  check('the PENDING link is untouched', counts.PENDING === 1, JSON.stringify(counts))

  const campaign = await prisma.campaign.findUniqueOrThrow({
    where: { id: past.campaignId },
    select: { status: true },
  })
  check('the campaign is EXPIRED', campaign.status === 'EXPIRED', campaign.status)

  const unaffected = await prisma.campaign.findUniqueOrThrow({
    where: { id: future.campaignId },
    select: { status: true },
  })
  check('a future campaign is untouched', unaffected.status === 'ACTIVE', unaffected.status)

  const again = await sweepExpired()
  check('running it again expires nothing more', again.linksExpired === 0 && again.campaignsExpired === 0, JSON.stringify(again))
}

async function reportsValueExactly(): Promise<void> {
  console.log('\n7. The report totals value with Decimal, not floating point')

  const findings = [
    { link: { amount: '0.1' } },
    { link: { amount: '0.2' } },
  ]
  check('0.1 + 0.2 is 0.3', findingsValue(findings) === '0.3', findingsValue(findings))
  check('and the float answer is not', String(0.1 + 0.2) !== '0.3')
  check(
    'seven decimal places survive',
    findingsValue([{ link: { amount: '922337203685.4775807' } }]) === '922337203685.4775807',
  )
}

/**
 * One unreadable link does not take the run down with it.
 *
 * Reconciliation is what catches every other bug in the system, so the worst
 * failure mode is the one where a single bad row stops it running at all —
 * the alarm silenced by the thing it was meant to report. The first link here
 * fails hard; the second must still be reconciled.
 */
async function oneBadLinkDoesNotAbortTheRun(): Promise<void> {
  console.log('\n· a link that cannot be read, followed by one that can')
  const f = await fixture(['ACTIVE', 'ACTIVE'])
  const [poison, healthy] = f.links as [(typeof f.links)[number], (typeof f.links)[number]]
  const recipient = Keypair.random().publicKey()

  const report = await reconcileCampaign(f.campaignId, {
    loadBalance: async (balanceId: string) => {
      if (balanceId === poison.balanceId) throw new Error('Horizon is having a bad day')
      return null
    },
    readDisposal: disposalBy(recipient),
  })

  check('the run completed', typeof report.linksChecked === 'number', JSON.stringify(report))
  check('both links were visited', report.linksChecked === 2, JSON.stringify(report))
  check('the unreadable one is unresolved', report.unresolved === 1, JSON.stringify(report))

  const after = await prisma.claimLink.findUniqueOrThrow({
    where: { id: healthy.id },
    select: { status: true, claimedBy: true },
  })
  check('the healthy link was still corrected', after.status === 'CLAIMED', after.status)
  check('with the claimant the ledger named', after.claimedBy === recipient, `${after.claimedBy}`)

  const stuck = await prisma.claimLink.findUniqueOrThrow({
    where: { id: poison.id },
    select: { status: true },
  })
  check('and the unreadable one is left alone', stuck.status === 'ACTIVE', stuck.status)
}

/**
 * The live Horizon reader, against the real network.
 *
 * Every other check here injects a fake DisposalReader, so none of them touch
 * the code that actually talks to Horizon. That gap hid a real bug: a 404 —
 * which is what an ID Horizon has no operations for looks like — threw, and
 * because one link's failure aborted the loop, a single unreadable row stopped
 * reconciliation for every remaining campaign. This check runs the real reader
 * against an ID that cannot exist, so the gap cannot reopen silently.
 */
async function theLiveReaderSurvivesAnUnknownBalance(): Promise<void> {
  console.log('\n· the live Horizon reader, on an id that does not exist')
  const absent = `00000000${'ab'.repeat(32)}`
  let threw: string | null = null
  let result: unknown = 'not run'
  try {
    result = await readDisposal(absent)
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error)
  }
  check('it does not throw', threw === null, `threw ${threw}`)
  check('it reports no disposal', result === null, JSON.stringify(result))
}

/**
 * The manual trigger cannot be used to pile up sweeps.
 *
 * A run is one Horizon read per ACTIVE link, so it takes minutes. Twenty
 * impatient clicks must not become twenty full sweeps queued behind each other.
 */
async function theManualTriggerDeduplicates(): Promise<void> {
  console.log('\n· twenty clicks of "Resync now"')
  const queue = reconcileJobs()
  await queue.obliterate({ force: true })
  for (let i = 0; i < 20; i += 1) await requestReconcile()
  const waiting = await queue.getWaitingCount()
  const delayed = await queue.getDelayedCount()
  check('queue exactly one sweep', waiting + delayed === 1, `${waiting} waiting, ${delayed} delayed`)

  const scoped = randomUUID()
  await requestReconcile(scoped)
  await requestReconcile(scoped)
  const after = (await queue.getWaitingCount()) + (await queue.getDelayedCount())
  check('a different campaign is its own scope', after === 2, `${after} queued`)
  await queue.obliterate({ force: true })
  await queue.close()
}

/**
 * The drift report puts criticals FIRST across mixed severities.
 *
 * Review on #12 found `orderBy: { severity: 'desc' }` on a String column,
 * which sorted 'warn' above 'error' — every critical at the bottom, below
 * every routine drift row, with a comment saying the opposite. The earlier
 * check only looked at one link's own finding, so no ordering was exercised.
 * This one produces a warn BEFORE an error and reads the list as the page does.
 */
async function criticalsSortFirst(): Promise<void> {
  console.log('\n· a warn finding recorded before an error one still lists after it')

  // Corrected drift → warn. Recorded first, so `firstSeenAt` would put it first.
  const drift = await fixture(['ACTIVE'])
  await reconcileCampaign(drift.campaignId, {
    loadBalance: holding([]),
    readDisposal: disposalBy(Keypair.random().publicKey()),
  })
  // Settled row, balance still on the ledger → error.
  const critical = await fixture(['CLAIMED'])
  await reconcileCampaign(critical.campaignId, {
    loadBalance: holding([critical.links[0]!.balanceId]),
    readDisposal: noDisposal,
  })

  const mine = new Set([drift.campaignId, critical.campaignId])
  const listed = (await openFindings()).filter((finding) => mine.has(finding.campaign.id))
  check('both findings are open', listed.length === 2, JSON.stringify(listed.map((f) => f.severity)))
  check('the error is listed first', listed[0]?.severity === 'error', JSON.stringify(listed.map((f) => f.severity)))
  check('the warn after it', listed[1]?.severity === 'warn', JSON.stringify(listed.map((f) => f.severity)))

  const whole = await openFindings()
  const firstWarn = whole.findIndex((f) => f.severity === 'warn')
  const lastError = whole.map((f) => f.severity).lastIndexOf('error')
  check(
    'and across the whole report no error sits below a warn',
    firstWarn === -1 || lastError === -1 || lastError < firstWarn,
    `last error at ${lastError}, first warn at ${firstWarn}`,
  )
}

/**
 * A scheduled pass is bounded, reports what it did not reach, and the next
 * pass continues from there rather than re-reading the same links.
 *
 * With one serial Horizon read per link and a five-minute schedule, an
 * unbounded pass over 10,000 links never finishes inside its interval and
 * nothing says so. The cursor is injected (in memory) so this does not depend
 * on Redis state left by a previous run.
 */
async function aPassIsBoundedAndResumes(): Promise<void> {
  console.log('\n· a pass of limit 2 over a set the limit does not cover')

  // Every other live link in the database is a candidate too, so this check
  // reads visits by which of ITS links got corrected, not by the totals.
  const f = await fixture(['ACTIVE', 'ACTIVE', 'ACTIVE'])
  const mine = new Set(f.links.map((l) => l.balanceId))
  const visited = new Set<string>()
  const deps = {
    loadBalance: async (balanceId: string) => {
      if (mine.has(balanceId)) visited.add(balanceId)
      // Still on the ledger, so nothing is corrected and the rows stay ACTIVE
      // — the check is about coverage, not drift.
      return { id: balanceId, asset: 'native', amount: '2.5000000', claimants: [] }
    },
    readDisposal: noDisposal,
  }

  const cursor = memoryPassCursor()

  const candidates = await prisma.claimLink.count({
    // The pass's own candidate set: a confirmed balance, or a split prize's confirmed parts (#162).
    where: { OR: [{ balanceId: { not: null } }, { tranches: { some: { balanceId: { not: null } } } }], campaign: { status: { in: ['ACTIVE', 'PARTIAL', 'EXPIRED'] } } },
  })
  const limit = 2
  const passes = Math.ceil(candidates / limit)

  const first = await reconcileAll(deps, { limit, cursor })
  check('the first pass stops at the limit', first.linksChecked === limit, JSON.stringify(first))
  check('and reports what it left', first.remaining === candidates - limit, `${first.remaining} of ${candidates - limit}`)
  // …and not only in the return value: /admin/reconciliation reads this (#43).
  const recorded = (await lastPassReports()).reconcile
  check('the shortfall is recorded for the admin page', recorded?.remaining === first.remaining && recorded.checked === limit && recorded.limit === limit, JSON.stringify(recorded))
  check('the cursor moved', cursor.value !== null)

  let last = first
  for (let i = 1; i < passes; i += 1) last = await reconcileAll(deps, { limit, cursor })
  check('the final pass reports nothing remaining', last.remaining === 0, JSON.stringify(last))
  check('and the admin page reads zero remaining', (await lastPassReports()).reconcile?.remaining === 0)
  check('every one of these links was reached across the passes', visited.size === 3, `${visited.size} of 3`)
  check('the cursor is cleared at the end of the set', cursor.value === null, `${cursor.value}`)

  visited.clear()
  await reconcileAll(deps, { limit, cursor })
  check('the next pass starts again from the top', visited.size <= limit)
}

/** #73, acceptance criterion 7: a ledger amount that differs from the link's row is flagged. */
async function flagsAnAmountMismatch(): Promise<void> {
  console.log('\n13. A balance whose ledger amount differs from its row is flagged, not corrected')

  const f = await fixture(['ACTIVE'])
  const report = await reconcileCampaign(f.campaignId, {
    // Still on the ledger — but holding 2.4, where the row says 2.5.
    loadBalance: async (balanceId: string) => ({ id: balanceId, asset: 'native', amount: '2.4000000', claimants: [] }),
    readDisposal: noDisposal,
  })
  check('counted as critical', report.critical === 1, JSON.stringify(report))

  const link = await prisma.claimLink.findUniqueOrThrow({ where: { id: f.links[0]!.id }, select: { status: true, amount: true } })
  check('the row is untouched', link.status === 'ACTIVE' && link.amount.toFixed() === '2.5', `${link.status} ${link.amount}`)

  const mine = (await openFindings()).filter((finding) => finding.link.id === f.links[0]!.id)
  check('an amount_mismatch finding is open', mine.length === 1 && mine[0]!.kind === 'amount_mismatch', JSON.stringify(mine.map((m) => m.kind)))
  check('and names both figures', /2\.4000000/.test(mine[0]?.detail ?? '') && /2\.5/.test(mine[0]?.detail ?? ''), mine[0]?.detail)

  // Agreeing again resolves it — a second clean run adds no noise (§10.13).
  await reconcileCampaign(f.campaignId, { loadBalance: holding([f.links[0]!.balanceId]), readDisposal: noDisposal })
  const after = (await openFindings()).filter((finding) => finding.link.id === f.links[0]!.id)
  check('resolved once the ledger and row agree', after.length === 0, JSON.stringify(after.map((m) => m.kind)))
}


// ---- Vesting (D1, #162): split prizes, one balance per part ----

const balanceIdOf = () => `00000000${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 72)
const hashOf = () => `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`

interface VestingPart { amount: string; status: LinkStatus; unlockAt?: Date | null; expiresAt?: Date; claimTxHash?: string }

async function vestingFixture(parts: VestingPart[], opts: { linkStatus?: LinkStatus; expiresAt?: Date; campaignStatus?: 'ACTIVE' | 'EXPIRED' } = {}) {
  const user = await prisma.user.create({ data: { username: `recon-v-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
  const sender = Keypair.random().publicKey()
  const expiresAt = opts.expiresAt ?? new Date(Date.now() + 30 * 86_400_000)
  const total = parts.reduce((sum, p) => sum.plus(p.amount), new Decimal(0))
  const campaign = await prisma.campaign.create({
    data: { userId: user.id, organizationId: await personalOrg(prisma, user.id), name: 'verify-reconcile-vesting', network: 'testnet', senderPublicKey: sender,
      assetCode: 'XLM', amountPerLink: total.toFixed(7), linkCount: 1, expiresAt, status: opts.campaignStatus ?? 'ACTIVE' },
    select: { id: true },
  })
  const link = await prisma.claimLink.create({
    data: { campaignId: campaign.id, ephemeralPublicKey: Keypair.random().publicKey(), amount: total.toFixed(7), status: opts.linkStatus ?? 'ACTIVE' },
    select: { id: true },
  })
  const rows = []
  for (const [i, part] of parts.entries()) {
    const balanceId = balanceIdOf()
    const row = await prisma.claimTranche.create({
      data: { linkId: link.id, index: i + 1, amount: part.amount, unlockAt: part.unlockAt ?? null, expiresAt: part.expiresAt ?? expiresAt, balanceId, status: part.status,
        claimTxHash: part.claimTxHash ?? (part.status === 'CLAIMED' ? hashOf() : null), claimedAt: part.status === 'CLAIMED' ? new Date('2026-09-30T10:00:00.000Z') : null },
      select: { id: true },
    })
    rows.push({ id: row.id, balanceId, amount: part.amount })
  }
  return { campaignId: campaign.id, linkId: link.id, sender, parts: rows }
}

/** A ledger holding exactly these balances, each at its own amount. */
const holdingParts = (parts: { balanceId: string; amount: string }[]) => async (balanceId: string) => {
  const part = parts.find((p) => p.balanceId === balanceId)
  return part ? { id: balanceId, asset: 'native', amount: new Decimal(part.amount).toFixed(7), claimants: [] } : null
}

/** Disposals by balance: who took each one, in which transaction. */
const disposals = (byBalance: Map<string, { claimant: string; hash: string }>) => async (balanceId: string) => {
  const d = byBalance.get(balanceId)
  return d ? { claimant: d.claimant, transactionHash: d.hash, claimedAt: DISPOSAL_TIME } : null
}

async function vestingPartClaimedOutsideKleym(): Promise<void> {
  console.log('\n14. Vesting: a part claimed outside Kleym is recorded from the ledger; the link follows its parts')

  const f = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '1.5', status: 'ACTIVE' }, { amount: '2', status: 'ACTIVE' }])
  const recipient = Keypair.random().publicKey()
  const h2 = hashOf(), h3 = hashOf()

  // Part 1 claimed through Kleym (gone), part 2 claimed elsewhere (gone), part 3 still on the ledger.
  const first = await reconcileCampaign(f.campaignId, {
    loadBalance: holdingParts([f.parts[2]!]),
    readDisposal: disposals(new Map([[f.parts[1]!.balanceId, { claimant: recipient, hash: h2 }]])),
  })
  check('the vesting link is read (it has no balance of its own)', first.linksChecked === 1, JSON.stringify(first))
  check('one part corrected', first.corrected === 1 && first.critical === 0 && first.unresolved === 0, JSON.stringify(first))
  const part2 = await prisma.claimTranche.findUniqueOrThrow({ where: { id: f.parts[1]!.id }, select: { status: true, claimTxHash: true, claimedAt: true } })
  check('part 2 is CLAIMED with the ledger hash and time', part2.status === 'CLAIMED' && part2.claimTxHash === h2 && part2.claimedAt?.getTime() === DISPOSAL_TIME.getTime(), JSON.stringify(part2))
  let link = await prisma.claimLink.findUniqueOrThrow({ where: { id: f.linkId }, select: { status: true, claimTxHash: true, claimedBy: true, deliveredAmount: true } })
  check('the link stays ACTIVE while part 3 can still be claimed', link.status === 'ACTIVE', link.status)
  const findings = await prisma.reconciliationFinding.findMany({ where: { linkId: f.linkId, resolvedAt: null }, select: { kind: true, detail: true } })
  check('one open claimed_on_chain finding naming part 2', findings.length === 1 && findings[0]!.kind === 'claimed_on_chain' && findings[0]!.detail.includes('part 2') && findings[0]!.detail.includes(h2), JSON.stringify(findings))

  const again = await reconcileCampaign(f.campaignId, {
    loadBalance: holdingParts([f.parts[2]!]),
    readDisposal: disposals(new Map([[f.parts[1]!.balanceId, { claimant: recipient, hash: h2 }]])),
  })
  check('a second run corrects nothing and adds no finding', again.corrected === 0 &&
    (await prisma.reconciliationFinding.count({ where: { linkId: f.linkId } })) === 1, JSON.stringify(again))

  // Part 3 is claimed elsewhere too: nothing can reach the recipient any more.
  const last = await reconcileCampaign(f.campaignId, {
    loadBalance: holdingParts([]),
    readDisposal: disposals(new Map([[f.parts[1]!.balanceId, { claimant: recipient, hash: h2 }], [f.parts[2]!.balanceId, { claimant: recipient, hash: h3 }]])),
  })
  check('part 3 corrected', last.corrected === 1, JSON.stringify(last))
  link = await prisma.claimLink.findUniqueOrThrow({ where: { id: f.linkId }, select: { status: true, claimTxHash: true, claimedBy: true, deliveredAmount: true } })
  check('the link is CLAIMED under its last claim, by the claimant the ledger named', link.status === 'CLAIMED' && link.claimTxHash === h3 && link.claimedBy === recipient, JSON.stringify(link))
  check('for the sum of every part claimed', new Decimal(link.deliveredAmount ?? '0').equals('4.5'), `${link.deliveredAmount}`)
  const valuation = await prisma.valuation.findUnique({ where: { linkId: f.linkId }, select: { amount: true, kind: true } })
  check('valued once, as a claim of what moved', !!valuation && valuation.kind === 'CLAIM' && new Decimal(valuation.amount.toString()).equals('4.5'), JSON.stringify(valuation))
}

async function vestingSenderReclaimAndCritical(): Promise<void> {
  console.log('\n15. Vesting: a part the sender took back, a settled part still on the ledger, and an unindexed part')

  // After expiry: part 1 claimed in Kleym, part 2 taken back by the sender outside Kleym.
  const expired = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '2', status: 'ACTIVE' }],
    { linkStatus: 'EXPIRED', campaignStatus: 'EXPIRED', expiresAt: new Date(Date.now() - 3_600_000) })
  const h = hashOf()
  const report = await reconcileCampaign(expired.campaignId, {
    loadBalance: holdingParts([]),
    readDisposal: disposals(new Map([[expired.parts[1]!.balanceId, { claimant: expired.sender, hash: h }]])),
  })
  const part = await prisma.claimTranche.findUniqueOrThrow({ where: { id: expired.parts[1]!.id }, select: { status: true, reclaimTxHash: true, reclaimedAt: true, claimTxHash: true } })
  check('the sender\'s disposal makes the part RECLAIMED, not CLAIMED', report.corrected === 1 && part.status === 'RECLAIMED' && part.reclaimTxHash === h && part.claimTxHash === null, JSON.stringify(part))
  const link = await prisma.claimLink.findUniqueOrThrow({ where: { id: expired.linkId }, select: { status: true, deliveredAmount: true } })
  check('the link is CLAIMED for the part the recipient took', link.status === 'CLAIMED' && new Decimal(link.deliveredAmount ?? '0').equals('1'), JSON.stringify(link))
  const reclaimedFinding = await prisma.reconciliationFinding.findFirst({ where: { linkId: expired.linkId, kind: 'reclaimed_on_chain', resolvedAt: null } })
  const claimRow = await prisma.valuation.findUnique({ where: { linkId: expired.linkId }, select: { kind: true, amount: true } })
  const partRow = await prisma.valuation.findUnique({ where: { trancheId: expired.parts[1]!.id }, select: { kind: true, amount: true, transactionHash: true, valuedAt: true } })
  check('the claimed part is valued on the link and the returned part as its own reversal, at its ledger time',
    claimRow?.kind === 'CLAIM' && new Decimal(claimRow.amount.toString()).equals('1') && partRow?.kind === 'RECLAIM' && new Decimal(partRow.amount.toString()).equals('2')
      && partRow.transactionHash === h && partRow.valuedAt.getTime() === part.reclaimedAt?.getTime(), JSON.stringify({ claimRow, partRow }))
  check('a reclaimed_on_chain finding names part 2', !!reclaimedFinding?.detail.includes('part 2'), reclaimedFinding?.detail ?? 'none')

  // A part recorded CLAIMED whose balance is still on the ledger, and a part gone with no indexed operation.
  const odd = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '1', status: 'ACTIVE' }, { amount: '1', status: 'ACTIVE' }])
  const r = await reconcileCampaign(odd.campaignId, { loadBalance: holdingParts([odd.parts[0]!, odd.parts[1]!]), readDisposal: noDisposal })
  check('one critical and one unresolved reported, nothing corrected', r.critical === 1 && r.unresolved === 1 && r.corrected === 0, JSON.stringify(r))
  const kinds = (await prisma.reconciliationFinding.findMany({ where: { linkId: odd.linkId, resolvedAt: null }, select: { kind: true, severity: true, detail: true } }))
  check('critical_still_on_ledger names part 1', kinds.some((k) => k.kind === 'critical_still_on_ledger' && k.severity === 'error' && k.detail.includes('part 1')), JSON.stringify(kinds))
  check('unresolved names part 3', kinds.some((k) => k.kind === 'unresolved' && k.detail.includes('part 3')), JSON.stringify(kinds))
  const untouched = await prisma.claimTranche.findMany({ where: { linkId: odd.linkId }, orderBy: { index: 'asc' }, select: { status: true } })
  check('no part is rewritten', untouched.map((t) => t.status).join() === 'CLAIMED,ACTIVE,ACTIVE', JSON.stringify(untouched))

  // Once the ledger agrees again, the link's findings close.
  const clean = await reconcileCampaign(odd.campaignId, { loadBalance: holdingParts([odd.parts[1]!, odd.parts[2]!]), readDisposal: noDisposal })
  const open = await prisma.reconciliationFinding.count({ where: { linkId: odd.linkId, resolvedAt: null } })
  check('a clean run resolves them', clean.critical === 0 && clean.unresolved === 0 && open === 0, `${open} open`)

  // A part whose ledger amount is not its row's.
  const mismatch = await vestingFixture([{ amount: '1', status: 'ACTIVE' }, { amount: '2', status: 'ACTIVE' }])
  const m = await reconcileCampaign(mismatch.campaignId, { loadBalance: holdingParts([mismatch.parts[0]!, { ...mismatch.parts[1]!, amount: '1.9' }]), readDisposal: noDisposal })
  const mf = await prisma.reconciliationFinding.findFirst({ where: { linkId: mismatch.linkId, kind: 'amount_mismatch' } })
  check('an amount mismatch on part 2 is critical and names it', m.critical === 1 && !!mf?.detail.includes('part 2'), mf?.detail ?? 'none')
}

async function vestingReturnedValuations(): Promise<void> {
  console.log('\n21. Vesting: every returned part is valued exactly once, whether Kleym or the sender returned it')
  const past = new Date(Date.now() - 3_600_000)
  const expired = { linkStatus: 'EXPIRED' as const, campaignStatus: 'EXPIRED' as const, expiresAt: past }
  const rowsOf = (campaignId: string) => prisma.valuation.findMany({ where: { campaignId }, select: { kind: true, amount: true, linkId: true, trancheId: true, reclaimBatchId: true } })
  const sumOf = (rows: { amount: { toString(): string } }[]) => rows.reduce((sum, r) => sum.plus(r.amount.toString()), new Decimal(0)).toFixed()

  // Part 1 returned by a Kleym refund batch, part 2 (later) by the sender outside Kleym: the link's own hash is no batch's.
  const mixed = await vestingFixture([{ amount: '1', status: 'ACTIVE' }, { amount: '2', status: 'ACTIVE' }], expired)
  const viaKleym = hashOf()
  await prisma.reclaimBatch.create({ data: { campaignId: mixed.campaignId, transactionHash: viaKleym, balanceCount: 1, amount: '1', ledgerSettledAt: past } })
  await prisma.claimTranche.update({ where: { id: mixed.parts[0]!.id }, data: { status: 'RECLAIMED', reclaimTxHash: viaKleym, reclaimedAt: new Date('2026-09-01T00:00:00Z') } })
  await reconcileCampaign(mixed.campaignId, { loadBalance: holdingParts([]), readDisposal: disposals(new Map([[mixed.parts[1]!.balanceId, { claimant: mixed.sender, hash: hashOf() }]])) })
  await revalueUnpriced(unpriced, 100_000)
  const rows = await rowsOf(mixed.campaignId)
  check('one row for the batch, one for the outside part, none for the link', rows.length === 2 && rows.every((r) => r.kind === 'RECLAIM' && r.linkId === null) && rows.some((r) => r.reclaimBatchId) && rows.some((r) => r.trancheId === mixed.parts[1]!.id), JSON.stringify(rows))
  check('and they add up to the prize', new Decimal(sumOf(rows)).equals('3'), sumOf(rows))
  await revalueUnpriced(unpriced, 100_000)
  check('a second pass adds nothing', (await rowsOf(mixed.campaignId)).length === 2)

  // A Kleym refund whose answer was lost: the ledger shows it before its batch is recorded.
  const flying = await vestingFixture([{ amount: '4', status: 'ACTIVE' }], expired)
  const lost = hashOf()
  await prisma.ledgerAttempt.create({ data: { scope: `reclaim:${flying.campaignId}`, campaignId: flying.campaignId, kind: 'RECLAIM', transactionHash: lost, preparedXdr: 'x', status: 'SUBMITTED', metadata: { amount: '4' } } })
  await reconcileCampaign(flying.campaignId, { loadBalance: holdingParts([]), readDisposal: disposals(new Map([[flying.parts[0]!.balanceId, { claimant: flying.sender, hash: lost }]])) })
  await revalueUnpriced(unpriced, 100_000)
  check('a refund still in flight is left to its batch', (await rowsOf(flying.campaignId)).length === 0)
  await prisma.reclaimBatch.create({ data: { campaignId: flying.campaignId, transactionHash: lost, balanceCount: 1, amount: '4', ledgerSettledAt: past } })
  await prisma.ledgerAttempt.update({ where: { transactionHash: lost }, data: { status: 'SETTLED' } })
  await revalueUnpriced(unpriced, 100_000)
  const landed = await rowsOf(flying.campaignId)
  check('and valued once, by the batch, when it is recorded', landed.length === 1 && !!landed[0]!.reclaimBatchId && new Decimal(sumOf(landed)).equals('4'), JSON.stringify(landed))

  // The write at correction time failed: the hourly pass creates the row.
  const missed = await vestingFixture([{ amount: '5', status: 'ACTIVE' }], expired)
  await prisma.claimTranche.update({ where: { id: missed.parts[0]!.id }, data: { status: 'RECLAIMED', reclaimTxHash: hashOf(), reclaimedAt: past } })
  await revalueUnpriced(unpriced, 100_000)
  check('the hourly pass creates a missing part row', (await rowsOf(missed.campaignId)).map((r) => r.trancheId).join() === missed.parts[0]!.id)
}

async function vestingLapsedPart(): Promise<void> {
  console.log('\n16. Vesting: once no part can reach the recipient, a lapsed part waits for reclaim and the link completes')

  // Part 1 claimed elsewhere; part 2 is past its own expiry and still on the ledger (the sender's to take back).
  const f = await vestingFixture([{ amount: '1', status: 'ACTIVE' }, { amount: '3', status: 'ACTIVE', expiresAt: new Date(Date.now() - 60_000) }])
  const recipient = Keypair.random().publicKey()
  const h = hashOf()
  await reconcileCampaign(f.campaignId, { loadBalance: holdingParts([f.parts[1]!]), readDisposal: disposals(new Map([[f.parts[0]!.balanceId, { claimant: recipient, hash: h }]])) })
  const link = await prisma.claimLink.findUniqueOrThrow({ where: { id: f.linkId }, select: { status: true, claimTxHash: true, deliveredAmount: true } })
  check('the link is CLAIMED for part 1 only', link.status === 'CLAIMED' && link.claimTxHash === h && new Decimal(link.deliveredAmount ?? '0').equals('1'), JSON.stringify(link))
  const lapsed = await prisma.claimTranche.findUniqueOrThrow({ where: { id: f.parts[1]!.id }, select: { status: true } })
  check('the lapsed part is left for reclaim', lapsed.status === 'ACTIVE', lapsed.status)

  // The whole campaign is past its deadline: the sender must still see the unclaimed part and be able to take it back.
  const past = new Date(Date.now() - 60_000)
  const x = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '1', status: 'CLAIMED' }, { amount: '0.5', status: 'ACTIVE' }], { linkStatus: 'EXPIRED', expiresAt: past, campaignStatus: 'EXPIRED' })
  await reconcileCampaign(x.campaignId, { loadBalance: holdingParts([x.parts[2]!]), readDisposal: disposals(new Map()) })
  const settled = await prisma.claimLink.findUniqueOrThrow({ where: { id: x.linkId }, select: { status: true } })
  check('after the deadline the link reads CLAIMED for the parts taken', settled.status === 'CLAIMED', settled.status)
  const open = await outstandingLinks(x.campaignId)
  check('and its unclaimed part is still outstanding', open.count === 1 && new Decimal(open.amount).equals('0.5'), JSON.stringify(open))
  const { organizationId } = await prisma.campaign.findUniqueOrThrow({ where: { id: x.campaignId }, select: { organizationId: true } })
  const home = await loadDashboard(organizationId, 'active')
  const row = home.campaigns.rows[0]
  check('Home keeps it in Active, with its parts counted', home.totals.active === 1 && home.totals.finished === 0 && row?.finished === false && row.parts?.claimed === 2 && row.parts.total === 3, JSON.stringify({ row, totals: home.totals }))
  check('and the claimed total is the parts taken, not the whole prize', home.distributed[0]?.amount === '2', JSON.stringify(home.distributed))
  const ledger = await loadOutstanding(x.campaignId, organizationId, async () => new Map([[x.parts[2]!.balanceId, '0.5000000']]))
  check('the ledger view finds the part’s own balance', ledger?.count === 1 && ledger.amount === '0.5' && ledger.rowsUnclaimed === 1, JSON.stringify(ledger))
  const waiting = await settleReclaimStatus(x.campaignId)
  check('the campaign is not settled while the part waits', waiting.remaining === 1 && waiting.status === 'EXPIRED', JSON.stringify(waiting))

  await prisma.claimTranche.update({ where: { id: x.parts[2]!.id }, data: { status: 'RECLAIMED', reclaimTxHash: hashOf(), reclaimedAt: new Date() } })
  const returned = await settleReclaimStatus(x.campaignId)
  check('once the part is returned the campaign is RECLAIMED and finished', returned.status === 'RECLAIMED' && (await loadDashboard(organizationId, 'finished')).totals.finished === 1, JSON.stringify(returned))
}

async function vestingSweepAndOutstanding(): Promise<void> {
  console.log('\n17. Vesting: the expiry sweep and the outstanding amount with parts in mixed states')

  const past = new Date(Date.now() - 3_600_000)
  const partial = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '1.5', status: 'ACTIVE' }], { expiresAt: past })
  const done = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '1', status: 'CLAIMED' }], { linkStatus: 'CLAIMED', expiresAt: past })
  await sweepExpired()
  const p = await prisma.claimLink.findUniqueOrThrow({ where: { id: partial.linkId }, select: { status: true } })
  const d = await prisma.claimLink.findUniqueOrThrow({ where: { id: done.linkId }, select: { status: true } })
  check('a partly claimed split prize is EXPIRED, ready for reclaim', p.status === 'EXPIRED', p.status)
  check('a fully claimed split prize is untouched', d.status === 'CLAIMED', d.status)
  const parts = await prisma.claimTranche.findMany({ where: { linkId: partial.linkId }, orderBy: { index: 'asc' }, select: { status: true, claimTxHash: true } })
  check('the claimed part keeps its hash; the open part stays for reclaim', parts[0]!.status === 'CLAIMED' && !!parts[0]!.claimTxHash && parts[1]!.status === 'ACTIVE', JSON.stringify(parts))

  const outstanding = await outstandingLinks(partial.campaignId)
  check('outstanding counts the link once, for its unclaimed part only', outstanding.count === 1 && new Decimal(outstanding.amount).equals('1.5'), JSON.stringify(outstanding))
  check('nothing is outstanding on the finished link', (await outstandingLinks(done.campaignId)).count === 0)
}

async function vestingInTheScheduledPass(): Promise<void> {
  console.log('\n20. Vesting: the scheduled pass reads split prizes')
  const f = await vestingFixture([{ amount: '1', status: 'ACTIVE' }])
  const recipient = Keypair.random().publicKey()
  const h = hashOf()
  let seen = false
  const report = await reconcileAll(
    { loadBalance: async (id) => { if (id === f.parts[0]!.balanceId) seen = true; return null }, readDisposal: async (id) => (id === f.parts[0]!.balanceId ? { claimant: recipient, transactionHash: h, claimedAt: DISPOSAL_TIME } : null) },
    { limit: 100_000, cursor: memoryPassCursor(), report: async () => {} },
  )
  check('the part was read', seen, JSON.stringify(report))
  const link = await prisma.claimLink.findUniqueOrThrow({ where: { id: f.linkId }, select: { status: true } })
  check('and the link completed from the ledger', link.status === 'CLAIMED', link.status)
}

async function vestingSettleGuards(): Promise<void> {
  console.log('\n19. Vesting: no settle on a critical part, no lapsed settle while a part is unresolved, and a settle that heals later')

  // Part 1 says CLAIMED but is still on the ledger; part 2 was claimed elsewhere.
  const crit = await vestingFixture([{ amount: '1', status: 'CLAIMED' }, { amount: '2', status: 'ACTIVE' }])
  const recipient = Keypair.random().publicKey()
  const h = hashOf()
  await reconcileCampaign(crit.campaignId, { loadBalance: holdingParts([crit.parts[0]!]), readDisposal: disposals(new Map([[crit.parts[1]!.balanceId, { claimant: recipient, hash: h }]])) })
  const critLink = await prisma.claimLink.findUniqueOrThrow({ where: { id: crit.linkId }, select: { status: true } })
  const critPart = await prisma.claimTranche.findUniqueOrThrow({ where: { id: crit.parts[1]!.id }, select: { status: true } })
  check('the corrected part is recorded', critPart.status === 'CLAIMED', critPart.status)
  check('but the link is not settled on money the ledger still holds', critLink.status === 'ACTIVE', critLink.status)
  check('and no valuation is written', (await prisma.valuation.count({ where: { linkId: crit.linkId } })) === 0)

  // Part 1 claimed elsewhere; part 2 past its expiry, gone, operation not indexed yet (it may have been claimed in time).
  const pending = await vestingFixture([{ amount: '1', status: 'ACTIVE' }, { amount: '2', status: 'ACTIVE', expiresAt: new Date(Date.now() - 60_000) }])
  await reconcileCampaign(pending.campaignId, { loadBalance: holdingParts([]), readDisposal: disposals(new Map([[pending.parts[0]!.balanceId, { claimant: recipient, hash: hashOf() }]])) })
  const pendingLink = await prisma.claimLink.findUniqueOrThrow({ where: { id: pending.linkId }, select: { status: true } })
  check('the lapsed rule waits while a part is unresolved', pendingLink.status === 'ACTIVE', pendingLink.status)

  // Once indexed, it was the recipient's: the link completes with both parts and the claimant read from the ledger.
  const h2 = hashOf()
  await reconcileCampaign(pending.campaignId, { loadBalance: holdingParts([]),
    readDisposal: disposals(new Map([[pending.parts[0]!.balanceId, { claimant: recipient, hash: hashOf() }], [pending.parts[1]!.balanceId, { claimant: recipient, hash: h2 }]])) })
  const done = await prisma.claimLink.findUniqueOrThrow({ where: { id: pending.linkId }, select: { status: true, deliveredAmount: true, claimedBy: true } })
  check('then it completes for both parts, by the ledger\'s claimant', done.status === 'CLAIMED' && new Decimal(done.deliveredAmount ?? '0').equals('3') && done.claimedBy === recipient, JSON.stringify(done))

  // Parts already corrected on an earlier run, link left ACTIVE (a stop between part and link): the next run settles it.
  const healed = await vestingFixture([{ amount: '1', status: 'CLAIMED', claimTxHash: hashOf() }, { amount: '1', status: 'CLAIMED' }])
  await reconcileCampaign(healed.campaignId, { loadBalance: holdingParts([]), readDisposal: async () => ({ claimant: recipient, transactionHash: hashOf(), claimedAt: DISPOSAL_TIME }) })
  const healedLink = await prisma.claimLink.findUniqueOrThrow({ where: { id: healed.linkId }, select: { status: true, claimedBy: true } })
  check('a link whose parts are all settled is settled on a run that corrects nothing', healedLink.status === 'CLAIMED' && healedLink.claimedBy === recipient, JSON.stringify(healedLink))
}

async function main(): Promise<void> {
  try {
    await correctsDriftTowardsTheChain()
    await tellsClaimFromReclaim()
    await refusesToCorrectTheCriticalCase()
    await flagsAnAmountMismatch()
    await doesNotGuessMidFlight()
    await isIdempotent()
    await sweepsExpiry()
    await reportsValueExactly()
    await oneBadLinkDoesNotAbortTheRun()
    await criticalsSortFirst()
    await aPassIsBoundedAndResumes()
    await theLiveReaderSurvivesAnUnknownBalance()
    await theManualTriggerDeduplicates()
    await vestingPartClaimedOutsideKleym()
    await vestingSenderReclaimAndCritical()
    await vestingLapsedPart()
    await vestingSweepAndOutstanding()
    await vestingSettleGuards()
    await vestingInTheScheduledPass()
    await vestingReturnedValuations()
  } finally {
    await prisma.$disconnect()
  }
  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

void main()
