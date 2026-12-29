/**
 * Verification for the claim API acceptance criteria on #10. Real Postgres and
 * real Redis.
 *
 * The checks here are the ones that fail by returning 200: a resolve response
 * that distinguishes "no such link" from "already claimed", a prepare that
 * builds a transaction against a database row rather than the ledger, a rate
 * limit that counts the wrong thing.
 *
 * Horizon is stubbed where the check is about Kleym's logic rather than
 * Stellar's. Where the check IS about the chain — that the four permutations
 * actually claim — that belongs on testnet and is scripts/spike-claim.ts, which
 * proved it (AGENT.md §7.2 keeps testnet out of the commit gate).
 *
 * Run: pnpm verify:claims
 */
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { applyEnvPlaceholders } from '../tests/env-placeholders'
import { startTestnetNetworkFixture } from '../tests/fixtures/horizon-network'
import { personalOrg } from '../tests/fixtures/tenant'

applyEnvPlaceholders()
const fixtureSponsor = Keypair.fromSecret(process.env.SPONSOR_SECRET_KEY!).publicKey()
const sourceAccount = { sequence: '100', nativeBalance: '10000.0000000' }
const stopNetworkFixture = await startTestnetNetworkFixture({ missingAccounts: true,
  accounts: new Map([[fixtureSponsor, sourceAccount]]), baseReserveStroops: 5_000_000 })

const { prisma } = await import('../src/lib/db/client')
const { redis } = await import('../src/lib/redis/client')
const { resolveLink, unavailableLink } = await import('../src/lib/api/claims')
const { rateLimit } = await import('../src/lib/auth/rate-limit')
const { RESOLVE_LIMIT, CLAIM_LIMIT } = await import('../src/lib/api/claim-problems')

let failures = 0
const check = (name: string, pass: boolean, detail = ''): void => {
  if (pass) console.log(`  PASS  ${name}`)
  else {
    failures += 1
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function makeUser(tag: string): Promise<string> {
  const user = await prisma.user.create({
    data: { username: `${tag}-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' },
    select: { id: true },
  })
  await personalOrg(prisma, user.id)
  return user.id
}

interface LinkOpts {
  status?: 'PENDING' | 'ACTIVE' | 'CLAIMED' | 'EXPIRED' | 'RECLAIMED' | 'FAILED'
  expiresAt?: Date
  campaignStatus?: 'DRAFT' | 'CREATING' | 'ACTIVE' | 'PARTIAL' | 'EXPIRED' | 'RECLAIMED' | 'CANCELLED'
  balanceId?: string | null
}

async function makeLink(opts: LinkOpts = {}): Promise<string> {
  const userId = await makeUser('claimer')
  const campaign = await prisma.campaign.create({
    data: {
      userId,
      organizationId: `org_${userId}`,
      name: 'verify-claims',
      network: 'testnet',
      senderPublicKey: Keypair.random().publicKey(),
      assetCode: 'XLM',
      amountPerLink: '2.5000000',
      linkCount: 1,
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 30 * 86_400_000),
      status: opts.campaignStatus ?? 'ACTIVE',
    },
    select: { id: true },
  })
  const key = Keypair.random().publicKey()
  await prisma.claimLink.create({
    data: {
      campaignId: campaign.id,
      ephemeralPublicKey: key,
      amount: '2.5000000',
      status: opts.status ?? 'ACTIVE',
      balanceId: opts.balanceId === undefined ? `00000000${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 72) : opts.balanceId,
    },
  })
  return key
}

/**
 * The enumeration property. SPEC.md §6.4.
 *
 * A live link is a bearer instrument, so any difference between "no such link"
 * and "expired" hands an attacker a way to walk the keyspace and find live
 * ones. Compared as serialised JSON, because a difference in key ORDER is
 * still a difference on the wire.
 */
async function resolveIsIdentical(): Promise<void> {
  console.log('\n1. resolve answers identically for every unavailable link')

  const unknown = Keypair.random().publicKey()
  const expired = await makeLink({ expiresAt: new Date(Date.now() - 1000) })
  const claimed = await makeLink({ status: 'CLAIMED' })
  const cancelled = await makeLink({ campaignStatus: 'CANCELLED' })
  const pending = await makeLink({ status: 'PENDING' })

  const answers = await Promise.all(
    [unknown, expired, claimed, cancelled, pending].map((k) => resolveLink(k)),
  )
  const serialised = answers.map((a) => JSON.stringify(a))

  check(
    'unknown, expired, claimed, cancelled and pending are byte-identical',
    new Set(serialised).size === 1,
    `${new Set(serialised).size} distinct shapes: ${[...new Set(serialised)].join(' | ').slice(0, 220)}`,
  )
  check('and they match the canonical unavailable shape', serialised[0] === JSON.stringify(unavailableLink()))
  check('which carries no campaign detail at all', !serialised[0]!.includes('verify-claims'))

  const live = await makeLink()
  const answer = await resolveLink(live)
  check('a live link does answer differently', answer.status === 'claimable', JSON.stringify(answer))
  check('and carries what the claim page needs', answer.amount === '2.5' && answer.assetCode === 'XLM', JSON.stringify(answer))

  // The key set must be identical too, or the shapes differ structurally even
  // when every value happens to be null.
  check(
    'both shapes have the same keys',
    JSON.stringify(Object.keys(answer).sort()) === JSON.stringify(Object.keys(unavailableLink()).sort()),
  )
}

/**
 * Rate limits are per endpoint and per IP. AGENT.md §5.6.
 *
 * The failure this catches is a shared bucket: if resolve and claim counted
 * against one key, twenty resolves would exhaust a recipient's ten prepares
 * before they ever tried to claim.
 */
async function limitsAreSeparate(): Promise<void> {
  console.log('\n2. resolve and claim hold separate per-IP budgets')

  /*
   * Unique per RUN. An earlier version drew from 250 addresses, so two runs in
   * quick succession shared a bucket and the second saw the first's counts —
   * three spurious failures, which read as a regression rather than as the
   * check colliding with itself.
   */
  const ip = `verify-${randomUUID()}`

  let allowed = 0
  for (let i = 0; i < RESOLVE_LIMIT.limit + 1; i += 1) {
    const r = await rateLimit(`claims:resolve:${ip}`, RESOLVE_LIMIT.limit, RESOLVE_LIMIT.windowSeconds)
    if (r.allowed) allowed += 1
  }
  check(`the first ${RESOLVE_LIMIT.limit} resolves are allowed`, allowed === RESOLVE_LIMIT.limit, `${allowed}`)
  const twentyFirst = await rateLimit(`claims:resolve:${ip}`, RESOLVE_LIMIT.limit, RESOLVE_LIMIT.windowSeconds)
  check('the 21st is refused', !twentyFirst.allowed)

  // Same IP, different endpoint: exhausting resolve must not exhaust claim.
  const claimFirst = await rateLimit(`claims:claim:${ip}`, CLAIM_LIMIT.limit, CLAIM_LIMIT.windowSeconds)
  check('claim from the same IP is unaffected', claimFirst.allowed)

  let claimAllowed = 1
  for (let i = 1; i < CLAIM_LIMIT.limit; i += 1) {
    if ((await rateLimit(`claims:claim:${ip}`, CLAIM_LIMIT.limit, CLAIM_LIMIT.windowSeconds)).allowed) claimAllowed += 1
  }
  check(`the first ${CLAIM_LIMIT.limit} claims are allowed`, claimAllowed === CLAIM_LIMIT.limit, `${claimAllowed}`)
  const eleventh = await rateLimit(`claims:claim:${ip}`, CLAIM_LIMIT.limit, CLAIM_LIMIT.windowSeconds)
  check('the 11th is refused', !eleventh.allowed)

  const otherIp = await rateLimit(`claims:claim:verify-${randomUUID()}`, CLAIM_LIMIT.limit, CLAIM_LIMIT.windowSeconds)
  check('another IP is unaffected', otherIp.allowed)
}

/**
 * The row is not the authority. AGENT.md §4.2.
 *
 * `loadClaimable` is exercised through `resolveLink`'s sibling path by driving
 * the states it must refuse. The ledger read itself is stubbed here; that it
 * reads the ledger AT ALL is the property under test.
 */
/**
 * The row is not the authority. AGENT.md §4.2.
 *
 * The ledger read is stubbed, which is the point: these assert on the REASON
 * each link is refused, not merely that it was. An earlier version asserted
 * only "not ok" and passed with the expiry check deleted — Horizon happened to
 * be unreachable for the throwaway sponsor key, so the call failed for an
 * unrelated reason and the check read as green.
 */
async function staleRowsAreRefused(): Promise<void> {
  console.log('\n3. prepare refuses what the row alone would allow')

  const { loadClaimable } = await import('../src/lib/api/claims')

  /** Pretends the balance is still on the ledger. */
  const present: Parameters<typeof loadClaimable>[1] = async (balanceId) => ({
    id: balanceId,
    asset: 'native',
    amount: '2.5000000',
    claimants: [],
  })
  /** Pretends it is gone — claimed or reclaimed already. */
  const absent: Parameters<typeof loadClaimable>[1] = async () => null

  const live = await makeLink()
  const ok = await loadClaimable(live, present)
  check('a live link with a live balance loads', ok.kind === 'ok', JSON.stringify(ok).slice(0, 140))

  /*
   * Acceptance criterion 2, and the one that most needs a stub: the row still
   * says ACTIVE and the balance is gone. Without the ledger read this returns
   * a preparable link and Kleym builds a transaction against nothing.
   */
  const vanished = await loadClaimable(live, absent)
  check(
    'an ACTIVE row whose balance has left the ledger is refused, with the reason the page reads',
    vanished.kind === 'conflict' && vanished.reason === 'already-claimed',
    JSON.stringify(vanished).slice(0, 140),
  )

  const expired = await makeLink({ expiresAt: new Date(Date.now() - 1000) })
  const past = await loadClaimable(expired, present)
  check(
    'an ACTIVE row past expiresAt is refused as expired, with the reason the page reads',
    past.kind === 'conflict' && past.reason === 'expired',
    JSON.stringify(past).slice(0, 140),
  )

  for (const [name, key] of [
    ['a link with no balance ID', await makeLink({ balanceId: null })],
    ['an already-CLAIMED link', await makeLink({ status: 'CLAIMED' })],
    ['a PENDING link', await makeLink({ status: 'PENDING' })],
    ['a cancelled campaign', await makeLink({ campaignStatus: 'CANCELLED' })],
    ['an unknown key', Keypair.random().publicKey()],
  ] as const) {
    const outcome = await loadClaimable(key, present)
    check(`${name} is not found`, outcome.kind === 'not-found', JSON.stringify(outcome).slice(0, 140))
  }
}

/**
 * submit must bind the envelope to the link it updates. Reported on #31.
 *
 * `ephemeralPublicKey` and `signedXdr` arrive as two independent inputs. Before
 * the binding check, a valid TX2 prepared for link A — which A's own holder
 * obtains legitimately — could be posted under link B's public key: the submit
 * succeeded, and B's row was written CLAIMED with A's hash and the attacker's
 * address while B's balance sat untouched on the ledger.
 *
 * That made knowing a PUBLIC KEY sufficient to destroy a link. The design rests
 * on the opposite — the seed is the bearer instrument, the public key is not.
 *
 * Horizon is injected, so these assert on which row was written and what went
 * into it rather than on whether a network call happened to fail.
 */
async function submitBindsToItsLink(): Promise<void> {
  console.log('\n4. submit refuses an envelope prepared for a different link')

  const { submitClaim } = await import('../src/lib/api/claims')
  const { buildClaim, buildMaterialise } = await import('../src/lib/stellar/claim')
  const { Account, Asset, Networks, TransactionBuilder } = await import('@stellar/stellar-sdk')

  const sponsor = Keypair.fromSecret(process.env.SPONSOR_SECRET_KEY!)
  const attacker = Keypair.random()
  const pairs = new Map<string, Keypair>()
  const { prepareAttempt } = await import('../src/lib/stellar/attempts')

  /** Never reaches the network — asserts on what the row becomes. */
  const accept = async (t: { hash: () => Buffer; sequence: string }) => {
    sourceAccount.sequence = t.sequence
    return { hash: t.hash().toString('hex'), successful: true }
  }

  async function linkWith(tag: string) {
    const oldKey = await makeLink()
    const pair = Keypair.random()
    const key = pair.publicKey()
    pairs.set(key, pair)
    await prisma.claimLink.update({ where: { ephemeralPublicKey: oldKey }, data: { ephemeralPublicKey: key } })
    const row = await prisma.claimLink.findUniqueOrThrow({
      where: { ephemeralPublicKey: key },
      select: { id: true, balanceId: true, campaignId: true },
    })
    return { tag, key, id: row.id, campaignId: row.campaignId, balanceId: row.balanceId! }
  }

  const a = await linkWith('a')
  const b = await linkWith('b')

  const tx2For = async (link: { key: string; id: string; campaignId: string; balanceId: string }) => {
    const plan = buildClaim(
      {
        sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence),
        sponsorPublicKey: sponsor.publicKey(),
        ephemeralPublicKey: link.key,
        recipientPublicKey: attacker.publicKey(),
        asset: Asset.native(),
        amount: '2.5000000',
        balanceId: link.balanceId,
        networkPassphrase: Networks.TESTNET,
        baseFee: '1000',
      },
      { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true },
    )
    const attempt = await prepareAttempt(`claim:${link.id}`, link.campaignId, 'CLAIM', plan.xdr,
      { requiredSigners: [sponsor.publicKey(), link.key] })
    const tx = TransactionBuilder.fromXDR(attempt.preparedXdr, Networks.TESTNET)
    tx.sign(sponsor, pairs.get(link.key)!)
    return tx.toXDR()
  }

  // THE ATTACK: link A's envelope, posted under link B's key.
  const crossed = await submitClaim(b.key, await tx2For(a), 'claim', accept)
  check(
    "link A's envelope is refused under link B's key",
    crossed.kind === 'conflict',
    JSON.stringify(crossed).slice(0, 160),
  )

  const victim = await prisma.claimLink.findUniqueOrThrow({
    where: { id: b.id },
    select: { status: true, claimTxHash: true, claimedBy: true },
  })
  check('the victim link is untouched', victim.status === 'ACTIVE', victim.status)
  check('and carries no hash or claimant', victim.claimTxHash === null && victim.claimedBy === null)

  // The attacker's own claim must still work — the check binds, it does not block.
  // Submitted twice at once (a double-click): both answer ok, the claim is recorded and audited once.
  const ownTx = await tx2For(a)
  const [own, ownTwin] = await Promise.all([submitClaim(a.key, ownTx, 'claim', accept), submitClaim(a.key, ownTx, 'claim', accept)])
  check("the holder's own envelope still succeeds", own.kind === 'ok', JSON.stringify(own).slice(0, 160))
  check('a concurrent double-submit of it answers ok too', ownTwin.kind === 'ok', JSON.stringify(ownTwin).slice(0, 160))
  const ownAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: a.id } })
  check('and the link is audited as claimed exactly once', ownAudits === 1, `${ownAudits}`)

  // Reconciliation reads the claim off the ledger while this submit is in flight: the submit still completes and audits it.
  const r = await linkWith('r')
  const reconcileMidway = async (t: { hash: () => Buffer; sequence: string }) => {
    await prisma.claimLink.update({ where: { id: r.id }, data: { status: 'CLAIMED', claimTxHash: t.hash().toString('hex'), claimedBy: attacker.publicKey() } })
    return accept(t)
  }
  const afterReconcile = await submitClaim(r.key, await tx2For(r), 'claim', reconcileMidway)
  const rRow = await prisma.claimLink.findUniqueOrThrow({ where: { id: r.id }, select: { status: true, claimedUnder: true, deliveredAmount: true } })
  const rAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: r.id } })
  check('a link reconciliation marks CLAIMED mid-submit is still completed by that submit', afterReconcile.kind === 'ok' &&
    rRow.status === 'CLAIMED' && rRow.claimedUnder !== null && rRow.deliveredAmount !== null && rAudits === 1, JSON.stringify({ afterReconcile, rRow, rAudits }).slice(0, 200))

  // Reconciliation records the claim from the ledger while the submit is in flight, and that submit stops before it
  // completes (deploy, crash): the attempt is left SUBMITTED. A retry, or the attempt-recovery worker, confirms the exact
  // hash by lookup (never a resubmit) and completes the link, once.
  {
    const s = await linkWith('s')
    const sXdr = await tx2For(s)
    const sHash = TransactionBuilder.fromXDR(sXdr, Networks.TESTNET).hash().toString('hex')
    await prisma.ledgerAttempt.update({ where: { scope: `claim:${s.id}` }, data: { status: 'SUBMITTED', submittedXdr: sXdr } })
    const settledAt = new Date(Date.now() - 5_000)
    await prisma.claimLink.update({ where: { id: s.id }, data: { status: 'CLAIMED', claimTxHash: sHash, claimedBy: attacker.publicKey(), claimedAt: settledAt, ledgerSettledAt: settledAt } })
    let resubmits = 0
    const neverResubmit = async (t: { hash: () => Buffer; sequence: string }) => { resubmits += 1; return accept(t) }
    const notIndexed = async () => null
    const waiting = await submitClaim(s.key, sXdr, 'claim', neverResubmit, notIndexed)
    const waitingAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: s.id } })
    check('a reconciled single payout whose hash is not indexed yet answers unavailable, resubmits nothing and completes nothing',
      waiting.kind === 'unavailable' && resubmits === 0 && waitingAudits === 0, JSON.stringify({ waiting, resubmits, waitingAudits }).slice(0, 200))
    const indexed = async (hash: string) => ({ hash, successful: true, settledAt: settledAt.toISOString() })
    const [sRetry, sTwin] = await Promise.all([submitClaim(s.key, sXdr, 'claim', neverResubmit, indexed), submitClaim(s.key, sXdr, 'claim', neverResubmit, indexed)])
    const sRow = await prisma.claimLink.findUniqueOrThrow({ where: { id: s.id }, select: { claimedUnder: true, deliveredAmount: true } })
    const sAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: s.id } })
    const sAttempt = await prisma.ledgerAttempt.findUniqueOrThrow({ where: { scope: `claim:${s.id}` }, select: { status: true } })
    check('once indexed, a retry completes it, once, even by two at once, without a resubmit', sRetry.kind === 'ok' && sTwin.kind === 'ok' &&
      resubmits === 0 && sRow.claimedUnder !== null && sRow.deliveredAmount !== null && sAudits === 1 && sAttempt.status === 'SETTLED',
    JSON.stringify({ sRetry, sTwin, resubmits, sRow, sAudits, sAttempt }).slice(0, 260))
    const sAgain = await submitClaim(s.key, sXdr, 'claim', neverResubmit, indexed)
    const sAuditsAfter = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: s.id } })
    check('and a later replay of it adds nothing', sAgain.kind === 'ok' && sAgain.value.replay && sAuditsAfter === 1, `${sAuditsAfter}`)
    // Never leave an open attempt on the sponsor source for the checks after this one, pass or fail.
    await prisma.ledgerAttempt.updateMany({ where: { scope: `claim:${s.id}`, status: 'SUBMITTED' }, data: { status: 'FAILED' } })
  }

  const claimed = await prisma.claimLink.findUniqueOrThrow({
    where: { id: a.id },
    select: { status: true, claimedBy: true },
  })
  check('their link is CLAIMED', claimed.status === 'CLAIMED', claimed.status)
  check(
    'and claimedBy is read from the envelope, not the request',
    claimed.claimedBy === attacker.publicKey(),
    `${claimed.claimedBy}`,
  )

  /*
   * The balance alone is not enough. An envelope can name THIS link's balance
   * while sourcing its payment and merge from another account — claiming the
   * right balance into the wrong place. Removing the op-source half of the
   * binding leaves the cross-link check above passing, so it needs its own.
   */
  const d = await linkWith('d')
  const mixed = buildClaim(
    {
      sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence),
      sponsorPublicKey: sponsor.publicKey(),
      ephemeralPublicKey: a.key, // someone else's account does the spending
      recipientPublicKey: attacker.publicKey(),
      asset: Asset.native(),
      amount: '2.5000000',
      balanceId: d.balanceId, // but D's balance is named
      networkPassphrase: Networks.TESTNET,
      baseFee: '1000',
    },
    { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true },
  )
  const mixedTx = TransactionBuilder.fromXDR(mixed.xdr, Networks.TESTNET)
  mixedTx.sign(sponsor)
  const mixedOutcome = await submitClaim(d.key, mixedTx.toXDR(), 'claim', accept)
  check(
    'an envelope naming this balance but spending another account is refused',
    mixedOutcome.kind === 'conflict',
    JSON.stringify(mixedOutcome).slice(0, 160),
  )

  // TX1 is bound by what it creates, not by a balance.
  const c = await linkWith('c')
  const tx1For = async (key: string) => {
    const built = buildMaterialise(
      {
        sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence),
        sponsorPublicKey: sponsor.publicKey(),
        ephemeralPublicKey: key,
        recipientPublicKey: key,
        asset: Asset.native(),
        amount: '2.5000000',
        balanceId: '00000000' + '0'.repeat(64),
        networkPassphrase: Networks.TESTNET,
        baseFee: '1000',
      },
      { ephemeralTrusts: false },
    )
    const row = await prisma.claimLink.findUniqueOrThrow({ where: { ephemeralPublicKey: key }, select: { id: true, campaignId: true } })
    const attempt = await prepareAttempt(`materialise:${row.id}`, row.campaignId, 'MATERIALISE', built.xdr,
      { requiredSigners: [sponsor.publicKey(), key] })
    const tx = TransactionBuilder.fromXDR(attempt.preparedXdr, Networks.TESTNET)
    tx.sign(sponsor, pairs.get(key)!)
    return tx.toXDR()
  }

  const crossedTx1 = await submitClaim(c.key, await tx1For(a.key), 'materialise', accept)
  check(
    "a TX1 that creates another link's account is refused",
    crossedTx1.kind === 'conflict',
    JSON.stringify(crossedTx1).slice(0, 160),
  )

  // The rejected cross-link request never submitted A's preparation. Release
  // that fixture reservation explicitly before preparing C on the same source.
  const abandoned = await prisma.ledgerAttempt.updateMany({ where: { scope: `materialise:${a.id}`,
    status: 'PREPARED', submittedXdr: null }, data: { status: 'FAILED' } })
  check('the rejected TX1 remained unsubmitted', abandoned.count === 1)

  const ownTx1 = await submitClaim(c.key, await tx1For(c.key), 'materialise', accept)
  check('its own TX1 succeeds', ownTx1.kind === 'ok', JSON.stringify(ownTx1).slice(0, 160))

  // An envelope Kleym did not build at all.
  const foreign = Keypair.random()
  const rogue = new TransactionBuilder(new Account(foreign.publicKey(), '1'), {
    fee: '1000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation((await import('@stellar/stellar-sdk')).Operation.bumpSequence({ bumpTo: '2' }))
    .setTimeout(60)
    .build()
  rogue.sign(foreign)
  const notOurs = await submitClaim(c.key, rogue.toXDR(), 'claim', accept)
  check('an envelope not sourced from the sponsor is refused', notOurs.kind === 'conflict')
}

/**
 * Vesting links (D1, #160). The holder sees the schedule, a claim before the
 * first unlock builds nothing, each round claims what is unlocked and records
 * it per tranche, and the link completes only with its last tranche.
 */
async function vestingClaims(): Promise<void> {
  console.log('\n5. vesting links claim tranche by tranche')

  const { loadClaimable, submitClaim } = await import('../src/lib/api/claims')
  const { buildClaim } = await import('../src/lib/stellar/claim')
  const { prepareAttempt } = await import('../src/lib/stellar/attempts')
  const { Account, Asset, Networks, TransactionBuilder } = await import('@stellar/stellar-sdk')
  const sponsor = Keypair.fromSecret(process.env.SPONSOR_SECRET_KEY!)
  const recipient = Keypair.random().publicKey()
  const accept = async (t: { hash: () => Buffer; sequence: string }) => {
    sourceAccount.sequence = t.sequence
    return { hash: t.hash().toString('hex'), successful: true }
  }
  const balance = () => `00000000${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 72)
  const expiresAt = new Date(Date.now() + 30 * 86_400_000)
  const unlockAt = new Date(Date.now() + 86_400_000)

  async function vestingLink(opts: { firstUnlock?: Date | null; wallet?: string } = {}) {
    const userId = await makeUser('vesting')
    const campaign = await prisma.campaign.create({
      data: { userId, organizationId: `org_${userId}`, name: 'verify-vesting', network: 'testnet', senderPublicKey: Keypair.random().publicKey(),
        assetCode: 'XLM', amountPerLink: '2.5000000', linkCount: 1, expiresAt, status: 'ACTIVE', ...(opts.wallet ? { claimPolicy: 'WALLET' as const } : {}) },
      select: { id: true, senderPublicKey: true },
    })
    const pair = Keypair.random()
    const link = await prisma.claimLink.create({
      data: { campaignId: campaign.id, ephemeralPublicKey: pair.publicKey(), amount: '2.5000000', status: 'ACTIVE', balanceId: null,
        ...(opts.wallet ? { recipientPublicKey: opts.wallet } : {}),
        tranches: { create: [
          { index: 1, amount: '1.2500000', unlockAt: opts.firstUnlock === undefined ? null : opts.firstUnlock, expiresAt, balanceId: balance(), status: 'ACTIVE' },
          { index: 2, amount: '1.2500000', unlockAt, expiresAt, balanceId: balance(), status: 'ACTIVE' },
        ] } },
      select: { id: true, campaignId: true, tranches: { select: { index: true, balanceId: true }, orderBy: { index: 'asc' } } },
    })
    return { pair, key: pair.publicKey(), id: link.id, campaignId: link.campaignId, sender: campaign.senderPublicKey, balances: link.tranches.map((t) => t.balanceId!) }
  }
  const present = (amount = '1.2500000', claimants: { destination: string; predicate: unknown }[] = []): Parameters<typeof loadClaimable>[1] =>
    async (balanceId) => ({ id: balanceId, asset: 'native', amount, claimants })
  const at = (date: Date) => async () => date

  const link = await vestingLink()
  const resolved = await resolveLink(link.key)
  check('resolve gives the holder the schedule, in order', resolved.status === 'claimable' &&
    JSON.stringify(resolved.schedule.map((t) => [t.index, t.amount, t.state])) === JSON.stringify([[1, '1.25', 'unlocked'], [2, '1.25', 'locked']]), JSON.stringify(resolved.schedule))
  check('and the shape still has exactly the unavailable keys', JSON.stringify(Object.keys(resolved).sort()) === JSON.stringify(Object.keys(unavailableLink()).sort()))
  check('a link paid in parts offers no conversion or exchange deposit', resolved.receiveAs.length === 0 && resolved.exchangeDeposit === false)

  const early = await vestingLink({ firstUnlock: unlockAt })
  const refused = await loadClaimable(early.key, present(), at(new Date()))
  check('before the first unlock, prepare refuses as locked and names the time', refused.kind === 'conflict' && refused.reason === 'locked' &&
    refused.detail.includes(unlockAt.toISOString().slice(0, 16).replace('T', ' ')), JSON.stringify(refused).slice(0, 200))
  const justBefore = await loadClaimable(early.key, present(), at(new Date(unlockAt.getTime() - 1000)))
  check('the ledger clock one second before unlock is still locked', justBefore.kind === 'conflict' && justBefore.reason === 'locked')

  const first = await loadClaimable(link.key, present(), at(new Date()))
  check('with one tranche unlocked, prepare takes exactly that tranche', first.kind === 'ok' &&
    JSON.stringify(first.value.balanceIds) === JSON.stringify([link.balances[0]]) && first.value.amount === '1.2500000' && first.value.vesting?.round === 0,
  JSON.stringify(first).slice(0, 200))
  const both = await loadClaimable(link.key, present(), at(unlockAt))
  check('at the unlock instant both tranches are taken in one claim, summed', both.kind === 'ok' && both.value.balanceIds.length === 2 && both.value.amount === '2.5000000')
  const mismatch = await loadClaimable(link.key, present('9.0000000'), at(new Date()))
  check('a tranche whose ledger amount differs is refused', mismatch.kind === 'conflict', JSON.stringify(mismatch).slice(0, 160))

  const tx2 = async (balanceIds: string[], amount: string, round: number) => {
    const plan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
      ephemeralPublicKey: link.key, recipientPublicKey: recipient, asset: Asset.native(), amount, balanceId: balanceIds[0]!, balanceIds,
      networkPassphrase: Networks.TESTNET, baseFee: '1000' },
    { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
    const attempt = await prepareAttempt(`claim:${link.id}:r${round}`, link.campaignId, 'CLAIM', plan.xdr, { requiredSigners: [sponsor.publicKey(), link.key] })
    const tx = TransactionBuilder.fromXDR(attempt.preparedXdr, Networks.TESTNET)
    tx.sign(sponsor, link.pair)
    return tx.toXDR()
  }

  const round1 = await tx2([link.balances[0]!], '1.2500000', 0)
  const firstSubmit = await submitClaim(link.key, round1, 'claim', accept)
  check('the first round submits', firstSubmit.kind === 'ok', JSON.stringify(firstSubmit).slice(0, 160))
  const afterFirst = await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id },
    select: { status: true, claimTxHash: true, tranches: { select: { index: true, status: true, claimTxHash: true }, orderBy: { index: 'asc' } } } })
  check('tranche 1 is CLAIMED with its own hash; tranche 2 is untouched', afterFirst.tranches[0]?.status === 'CLAIMED' &&
    firstSubmit.kind === 'ok' && afterFirst.tranches[0]?.claimTxHash === firstSubmit.value.hash && afterFirst.tranches[1]?.status === 'ACTIVE', JSON.stringify(afterFirst))
  check('the link stays ACTIVE with no link-level claim yet', afterFirst.status === 'ACTIVE' && afterFirst.claimTxHash === null)
  const replay = await submitClaim(link.key, round1, 'claim', accept)
  check('resubmitting round 1 answers as a replay', replay.kind === 'ok' && replay.value.replay, JSON.stringify(replay).slice(0, 160))
  const again = await tx2([link.balances[0]!], '1.2500000', 1)
  const twice = await submitClaim(link.key, again, 'claim', accept)
  check('an envelope that claims an already-claimed tranche is refused', twice.kind === 'conflict', JSON.stringify(twice).slice(0, 160))
  await prisma.ledgerAttempt.updateMany({ where: { scope: `claim:${link.id}:r1`, status: 'PREPARED' }, data: { status: 'FAILED' } })
  const resolvedMid = await resolveLink(link.key)
  check('resolve shows tranche 1 claimed', resolvedMid.schedule[0]?.state === 'claimed', JSON.stringify(resolvedMid.schedule))

  const round2 = await tx2([link.balances[1]!], '1.2500000', 1)
  // A double-click on the last round: both submits answer ok, the completion side effects happen once.
  const [last, lastTwin] = await Promise.all([submitClaim(link.key, round2, 'claim', accept), submitClaim(link.key, round2, 'claim', accept)])
  check('the last round submits', last.kind === 'ok', JSON.stringify(last).slice(0, 160))
  check('a concurrent double-submit of the last round answers ok too', lastTwin.kind === 'ok', JSON.stringify(lastTwin).slice(0, 160))
  const lastAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: link.id } })
  check('and the link is audited as claimed exactly once', lastAudits === 1, `${lastAudits}`)
  const done = await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id }, select: { status: true, claimTxHash: true, deliveredAmount: true, claimedBy: true } })
  check('the link is CLAIMED after its last tranche, for the whole amount', done.status === 'CLAIMED' && last.kind === 'ok' &&
    done.claimTxHash === last.value.hash && done.deliveredAmount?.toString() === '2.5' && done.claimedBy === recipient, JSON.stringify(done))
  check('and resolve now answers like any claimed link', JSON.stringify(await resolveLink(link.key)) === JSON.stringify(unavailableLink()))

  // #182 F2: reconciliation records the last round from the ledger, and settles the link, while its submit is in flight.
  {
    const { settleVestingLinks } = await import('../src/lib/api/reclaim')
    const raced = await vestingLink()
    const racedPlan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
      ephemeralPublicKey: raced.key, recipientPublicKey: recipient, asset: Asset.native(), amount: '2.5000000', balanceId: raced.balances[0]!,
      balanceIds: raced.balances, networkPassphrase: Networks.TESTNET, baseFee: '1000' },
    { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
    const racedAttempt = await prepareAttempt(`claim:${raced.id}:r0`, raced.campaignId, 'CLAIM', racedPlan.xdr, { requiredSigners: [sponsor.publicKey(), raced.key] })
    const racedTx = TransactionBuilder.fromXDR(racedAttempt.preparedXdr, Networks.TESTNET)
    racedTx.sign(sponsor, raced.pair)
    const reconcileDuringSubmit = async (t: { hash: () => Buffer; sequence: string }) => {
      const landed = await accept(t)
      // What reconcileVestingLink writes for parts it finds claimed on the ledger, then the settle it runs.
      await prisma.claimTranche.updateMany({ where: { linkId: raced.id }, data: { status: 'CLAIMED', claimTxHash: landed.hash, claimedAt: new Date() } })
      await settleVestingLinks(raced.campaignId, { linkIds: [raced.id], claimantOf: async () => recipient })
      return landed
    }
    const racedSubmit = await submitClaim(raced.key, racedTx.toXDR(), 'claim', reconcileDuringSubmit)
    const racedRow = await prisma.claimLink.findUniqueOrThrow({ where: { id: raced.id }, select: { status: true, deliveredAmount: true } })
    check('a last round reconciliation settled mid-submit still completes: ok, CLAIMED for the whole amount', racedSubmit.kind === 'ok' &&
      racedRow.status === 'CLAIMED' && racedRow.deliveredAmount?.toString() === '2.5', JSON.stringify({ racedSubmit, racedRow }).slice(0, 200))
    const racedAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: raced.id } })
    check('and its submit still writes the link.claim audit row, once', racedAudits === 1, `${racedAudits}`)
    const racedReplay = await submitClaim(raced.key, racedTx.toXDR(), 'claim', accept)
    const racedAuditsAfter = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: raced.id } })
    check('a later replay of the same round adds nothing', racedReplay.kind === 'ok' && racedReplay.value.replay && racedAuditsAfter === 1, `${racedAuditsAfter}`)

    // #184 F1: the last round is already recorded and the link settled, but its attempt is still CONFIRMED: the submit
    // that recorded it stopped, or has not settled yet. A retry (or the attempt-recovery worker) completes it, once.
    const stuck = await vestingLink()
    const stuckPlan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
      ephemeralPublicKey: stuck.key, recipientPublicKey: recipient, asset: Asset.native(), amount: '2.5000000', balanceId: stuck.balances[0]!,
      balanceIds: stuck.balances, networkPassphrase: Networks.TESTNET, baseFee: '1000' },
    { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
    const stuckAttempt = await prepareAttempt(`claim:${stuck.id}:r0`, stuck.campaignId, 'CLAIM', stuckPlan.xdr, { requiredSigners: [sponsor.publicKey(), stuck.key] })
    const stuckTx = TransactionBuilder.fromXDR(stuckAttempt.preparedXdr, Networks.TESTNET)
    stuckTx.sign(sponsor, stuck.pair)
    const settledAt = new Date(Date.now() - 5_000)
    await prisma.ledgerAttempt.update({ where: { scope: stuckAttempt.scope }, data: { status: 'CONFIRMED', submittedXdr: stuckTx.toXDR(), ledgerSettledAt: settledAt } })
    await prisma.claimTranche.updateMany({ where: { linkId: stuck.id }, data: { status: 'CLAIMED', claimTxHash: stuckAttempt.transactionHash, claimedAt: settledAt } })
    await settleVestingLinks(stuck.campaignId, { linkIds: [stuck.id], claimantOf: async () => recipient })
    const [retry, retryTwin] = await Promise.all([submitClaim(stuck.key, stuckTx.toXDR(), 'claim', accept), submitClaim(stuck.key, stuckTx.toXDR(), 'claim', accept)])
    const stuckAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: stuck.id } })
    const stuckRound = await prisma.ledgerAttempt.findUniqueOrThrow({ where: { scope: stuckAttempt.scope }, select: { status: true } })
    check('a recorded last round whose attempt is still CONFIRMED is completed by a retry, once, even by two at once', retry.kind === 'ok' && retryTwin.kind === 'ok' &&
      stuckAudits === 1 && stuckRound.status === 'SETTLED', JSON.stringify({ retry, retryTwin, stuckAudits, stuckRound }).slice(0, 240))
    const stuckAgain = await submitClaim(stuck.key, stuckTx.toXDR(), 'claim', accept)
    const stuckAuditsAfter = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: stuck.id } })
    check('and a later replay of it adds nothing', stuckAgain.kind === 'ok' && stuckAgain.value.replay && stuckAuditsAfter === 1, `${stuckAuditsAfter}`)

    // #184 F5: every part recorded but the link not settled yet (reconciliation between its two writes): a retry there
    // must leave the attempt CONFIRMED, so whoever settles it next still completes the link.
    const gap = await vestingLink()
    const gapPlan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
      ephemeralPublicKey: gap.key, recipientPublicKey: recipient, asset: Asset.native(), amount: '2.5000000', balanceId: gap.balances[0]!,
      balanceIds: gap.balances, networkPassphrase: Networks.TESTNET, baseFee: '1000' },
    { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
    const gapAttempt = await prepareAttempt(`claim:${gap.id}:r0`, gap.campaignId, 'CLAIM', gapPlan.xdr, { requiredSigners: [sponsor.publicKey(), gap.key] })
    const gapTx = TransactionBuilder.fromXDR(gapAttempt.preparedXdr, Networks.TESTNET)
    gapTx.sign(sponsor, gap.pair)
    await prisma.ledgerAttempt.update({ where: { scope: gapAttempt.scope }, data: { status: 'CONFIRMED', submittedXdr: gapTx.toXDR(), ledgerSettledAt: settledAt } })
    await prisma.claimTranche.updateMany({ where: { linkId: gap.id }, data: { status: 'CLAIMED', claimTxHash: gapAttempt.transactionHash, claimedAt: settledAt } })
    const early = await submitClaim(gap.key, gapTx.toXDR(), 'claim', accept)
    const gapRound = await prisma.ledgerAttempt.findUniqueOrThrow({ where: { scope: gapAttempt.scope }, select: { status: true } })
    check('a retry before the link is settled answers as a replay and leaves the attempt CONFIRMED', early.kind === 'ok' && early.value.replay && gapRound.status === 'CONFIRMED', JSON.stringify({ early, gapRound }).slice(0, 200))
    await settleVestingLinks(gap.campaignId, { linkIds: [gap.id], claimantOf: async () => recipient })
    const gapDone = await submitClaim(gap.key, gapTx.toXDR(), 'claim', accept)
    const gapAudits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: gap.id } })
    check('and once the link is settled, the next retry completes it, once', gapDone.kind === 'ok' && !gapDone.value.replay && gapAudits === 1, `${gapAudits}`)
  }

  // Reconciliation records the last round and settles the link while its attempt is still SUBMITTED (Horizon timed out on
  // the submit, and the submit stopped). A retry, or the attempt-recovery worker, confirms the exact hash by lookup
  // (never a resubmit) and completes the link, once, keeping the ledger time reconciliation recorded.
  {
    const { settleVestingLinks } = await import('../src/lib/api/reclaim')
    const signedRound = async (l: Awaited<ReturnType<typeof vestingLink>>, balances: string[], amount: string, scope: string) => {
      const plan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
        ephemeralPublicKey: l.key, recipientPublicKey: recipient, asset: Asset.native(), amount, balanceId: balances[0]!,
        balanceIds: balances, networkPassphrase: Networks.TESTNET, baseFee: '1000' },
      { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
      const prepared = await prepareAttempt(scope, l.campaignId, 'CLAIM', plan.xdr, { requiredSigners: [sponsor.publicKey(), l.key] })
      const tx = TransactionBuilder.fromXDR(prepared.preparedXdr, Networks.TESTNET)
      tx.sign(sponsor, l.pair)
      return { xdr: tx.toXDR(), hash: prepared.transactionHash, scope: prepared.scope }
    }
    let resubmits = 0
    const neverResubmit = async (t: { hash: () => Buffer; sequence: string }) => { resubmits += 1; return accept(t) }
    const settledAt = new Date(Date.now() - 5_000)

    const pending = await vestingLink()
    const round = await signedRound(pending, pending.balances, '2.5000000', `claim:${pending.id}:r0`)
    await prisma.ledgerAttempt.update({ where: { scope: round.scope }, data: { status: 'SUBMITTED', submittedXdr: round.xdr } })
    await prisma.claimTranche.updateMany({ where: { linkId: pending.id }, data: { status: 'CLAIMED', claimTxHash: round.hash, claimedAt: settledAt } })
    await settleVestingLinks(pending.campaignId, { linkIds: [pending.id], claimantOf: async () => recipient })
    const before = await prisma.claimLink.findUniqueOrThrow({ where: { id: pending.id }, select: { status: true, ledgerSettledAt: true } })
    const waiting = await submitClaim(pending.key, round.xdr, 'claim', neverResubmit, async () => null)
    check('a recorded last round whose hash is not indexed yet answers unavailable and resubmits nothing',
      before.status === 'CLAIMED' && waiting.kind === 'unavailable' && resubmits === 0, JSON.stringify({ before, waiting, resubmits }).slice(0, 200))
    // Indexed without a ledger time: the link keeps the one reconciliation recorded.
    const indexed = async (hash: string) => ({ hash, successful: true })
    const [retry, twin] = await Promise.all([submitClaim(pending.key, round.xdr, 'claim', neverResubmit, indexed), submitClaim(pending.key, round.xdr, 'claim', neverResubmit, indexed)])
    const audits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: pending.id } })
    const attemptRow = await prisma.ledgerAttempt.findUniqueOrThrow({ where: { scope: round.scope }, select: { status: true } })
    const after = await prisma.claimLink.findUniqueOrThrow({ where: { id: pending.id }, select: { ledgerSettledAt: true, claimedAt: true } })
    check('once indexed, a retry completes it, once, even by two at once, without a resubmit', retry.kind === 'ok' && twin.kind === 'ok' &&
      resubmits === 0 && audits === 1 && attemptRow.status === 'SETTLED', JSON.stringify({ retry, twin, resubmits, audits, attemptRow }).slice(0, 240))
    check('and completing keeps the ledger time reconciliation recorded', before.ledgerSettledAt !== null &&
      after.ledgerSettledAt?.getTime() === before.ledgerSettledAt.getTime() && after.claimedAt !== null, JSON.stringify({ before, after }))
    await prisma.ledgerAttempt.updateMany({ where: { scope: round.scope, status: 'SUBMITTED' }, data: { status: 'FAILED' } })

    // A link whose recorded round was NOT its last: that round recorded part 1 (and counted it), then the sender took
    // back part 2 and the link settled under part 1's hash. A retry of that round must not complete the link again.
    // Part 2 expires after the round and is taken back after that, as on the ledger.
    const tookBack = async (opts: { part2Expiry: Date; roundTime: Date | null }) => {
      const l = await vestingLink()
      const r = await signedRound(l, [l.balances[0]!], '1.2500000', `claim:${l.id}:r0`)
      await prisma.ledgerAttempt.update({ where: { scope: r.scope }, data: { status: 'CONFIRMED', submittedXdr: r.xdr, ledgerSettledAt: opts.roundTime } })
      await prisma.claimTranche.update({ where: { linkId_index: { linkId: l.id, index: 1 } }, data: { status: 'CLAIMED', claimTxHash: r.hash, claimedAt: opts.roundTime } })
      await prisma.claimTranche.update({ where: { linkId_index: { linkId: l.id, index: 2 } }, data: { status: 'RECLAIMED', unlockAt: new Date(opts.part2Expiry.getTime() - 600_000), expiresAt: opts.part2Expiry } })
      await settleVestingLinks(l.campaignId, { linkIds: [l.id], claimantOf: async () => recipient })
      const row = await prisma.claimLink.findUniqueOrThrow({ where: { id: l.id }, select: { status: true, claimTxHash: true } })
      const retry = await submitClaim(l.key, r.xdr, 'claim', accept)
      const audits = await prisma.auditLog.count({ where: { action: 'link.claim', entityId: l.id } })
      return { settled: row.status === 'CLAIMED' && row.claimTxHash === r.hash, retry, audits }
    }
    const partial = await tookBack({ part2Expiry: new Date(settledAt.getTime() + 2_000), roundTime: settledAt })
    check('a retry of a non-final round on a link a take-back finished answers as a replay and completes nothing',
      partial.settled && partial.retry.kind === 'ok' && partial.retry.value.replay && partial.audits === 0, JSON.stringify(partial).slice(0, 240))
    const unknownTime = await tookBack({ part2Expiry: new Date(settledAt.getTime() + 2_000), roundTime: null })
    check('with no ledger time for that round, a link with a part taken back is not completed from it either',
      unknownTime.settled && unknownTime.retry.kind === 'ok' && unknownTime.retry.value.replay && unknownTime.audits === 0, JSON.stringify(unknownTime).slice(0, 240))
    const lapsedFirst = await tookBack({ part2Expiry: new Date(settledAt.getTime() - 60_000), roundTime: settledAt })
    check('a round that claimed the last open part, after the other had lapsed, is final: the retry completes it, once',
      lapsedFirst.settled && lapsedFirst.retry.kind === 'ok' && !lapsedFirst.retry.value.replay && lapsedFirst.audits === 1, JSON.stringify(lapsedFirst).slice(0, 240))

    // An earlier round that reconciliation recorded while its attempt was still SUBMITTED: a retry confirms the attempt by
    // lookup and settles it, so it no longer holds the sponsor source, and the link stays open for its next part.
    const early = await vestingLink()
    const earlyRound = await signedRound(early, [early.balances[0]!], '1.2500000', `claim:${early.id}:r0`)
    await prisma.ledgerAttempt.update({ where: { scope: earlyRound.scope }, data: { status: 'SUBMITTED', submittedXdr: earlyRound.xdr } })
    await prisma.claimTranche.update({ where: { linkId_index: { linkId: early.id, index: 1 } }, data: { status: 'CLAIMED', claimTxHash: earlyRound.hash, claimedAt: settledAt } })
    const earlyRetry = await submitClaim(early.key, earlyRound.xdr, 'claim', neverResubmit, async (hash: string) => ({ hash, successful: true, settledAt: settledAt.toISOString() }))
    const earlyAttempt = await prisma.ledgerAttempt.findUniqueOrThrow({ where: { scope: earlyRound.scope }, select: { status: true } })
    const earlyLink = await prisma.claimLink.findUniqueOrThrow({ where: { id: early.id }, select: { status: true } })
    check('a SUBMITTED attempt of an earlier round reconciliation recorded is confirmed by a retry and settled, without a resubmit',
      earlyRetry.kind === 'ok' && earlyRetry.value.replay && earlyAttempt.status === 'SETTLED' && earlyLink.status === 'ACTIVE' && resubmits === 0,
    JSON.stringify({ earlyRetry, earlyAttempt, earlyLink, resubmits }).slice(0, 240))
    // That round's audit row (#189): written by the retry that settled the attempt, once, however many follow.
    await submitClaim(early.key, earlyRound.xdr, 'claim', neverResubmit)
    const earlyAudits = await prisma.auditLog.findMany({ where: { action: 'link.tranche_claim', entityId: early.id }, select: { metadata: true } })
    const noted = earlyAudits[0]?.metadata as { tranches?: string; remaining?: number; claimTxHash?: string; claimedBy?: string } | undefined
    check('and the round gets its audit row, once, naming its part and hash', earlyAudits.length === 1 && noted?.tranches === '1' &&
      noted.remaining === 1 && noted.claimTxHash === earlyRound.hash && noted.claimedBy === recipient, JSON.stringify(earlyAudits))
    await prisma.ledgerAttempt.updateMany({ where: { scope: earlyRound.scope, status: 'SUBMITTED' }, data: { status: 'FAILED' } })

    // The same recorded round retried by two at once: only the one that settles the attempt writes the row.
    const raced = await vestingLink()
    const racedRound = await signedRound(raced, [raced.balances[0]!], '1.2500000', `claim:${raced.id}:r0`)
    await prisma.ledgerAttempt.update({ where: { scope: racedRound.scope }, data: { status: 'CONFIRMED', submittedXdr: racedRound.xdr, ledgerSettledAt: settledAt } })
    await prisma.claimTranche.update({ where: { linkId_index: { linkId: raced.id, index: 1 } }, data: { status: 'CLAIMED', claimTxHash: racedRound.hash, claimedAt: settledAt } })
    await Promise.all([1, 2, 3].map(() => submitClaim(raced.key, racedRound.xdr, 'claim', neverResubmit)))
    const racedAudits = await prisma.auditLog.count({ where: { action: 'link.tranche_claim', entityId: raced.id } })
    check('three retries at once write one audit row', racedAudits === 1, `${racedAudits}`)
  }

  // Another link's tranche envelope, posted under this link's key, is not this link's.
  const other = await vestingLink()
  const foreignPlan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
    ephemeralPublicKey: link.key, recipientPublicKey: recipient, asset: Asset.native(), amount: '1.2500000', balanceId: other.balances[0]!,
    balanceIds: [other.balances[0]!], networkPassphrase: Networks.TESTNET, baseFee: '1000' },
  { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
  const foreignTx = TransactionBuilder.fromXDR(foreignPlan.xdr, Networks.TESTNET)
  foreignTx.sign(sponsor, link.pair)
  const crossed = await submitClaim(other.key, foreignTx.toXDR(), 'claim', accept)
  check("an envelope naming another link's tranche is refused under that link's key", crossed.kind === 'conflict', JSON.stringify(crossed).slice(0, 160))

  // A round whose transaction reached the network but was not recorded holds the next prepare back.
  const pending = await vestingLink()
  await prisma.ledgerAttempt.create({ data: { scope: `claim:${pending.id}:r0`, campaignId: pending.campaignId, kind: 'CLAIM', preparedXdr: round1,
    transactionHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), metadata: {}, status: 'CONFIRMED', submittedXdr: round1 } })
  const heldBack = await loadClaimable(pending.key, present(), at(unlockAt))
  check('an unrecorded confirmed round holds the next prepare back instead of replacing it', heldBack.kind === 'unavailable', JSON.stringify(heldBack).slice(0, 160))

  // A tranche that expires inside the signing window is left out of the round.
  const closing = await vestingLink()
  await prisma.claimTranche.update({ where: { linkId_index: { linkId: closing.id, index: 1 } }, data: { expiresAt: new Date(Date.now() + 60_000) } })
  const closingLoad = await loadClaimable(closing.key, present(), at(unlockAt))
  check('a tranche expiring within the signing window is not put in the round', closingLoad.kind === 'ok' &&
    JSON.stringify(closingLoad.value.balanceIds) === JSON.stringify([closing.balances[1]]), JSON.stringify(closingLoad).slice(0, 200))

  // A tranche that lapsed unclaimed does not stop the link completing; it completes for what was delivered.
  const lapsed = await vestingLink()
  await prisma.claimTranche.update({ where: { linkId_index: { linkId: lapsed.id, index: 1 } }, data: { expiresAt: new Date(Date.now() - 1000) } })
  const lapsedPlan = buildClaim({ sponsorAccount: new Account(sponsor.publicKey(), sourceAccount.sequence), sponsorPublicKey: sponsor.publicKey(),
    ephemeralPublicKey: lapsed.key, recipientPublicKey: recipient, asset: Asset.native(), amount: '1.2500000', balanceId: lapsed.balances[1]!,
    balanceIds: [lapsed.balances[1]!], networkPassphrase: Networks.TESTNET, baseFee: '1000' },
  { ephemeralExists: true, ephemeralTrusts: false, recipientExists: true, recipientTrusts: true })
  const lapsedAttempt = await prepareAttempt(`claim:${lapsed.id}:r0`, lapsed.campaignId, 'CLAIM', lapsedPlan.xdr, { requiredSigners: [sponsor.publicKey(), lapsed.key] })
  const lapsedTx = TransactionBuilder.fromXDR(lapsedAttempt.preparedXdr, Networks.TESTNET)
  lapsedTx.sign(sponsor, lapsed.pair)
  const lapsedSubmit = await submitClaim(lapsed.key, lapsedTx.toXDR(), 'claim', accept)
  const lapsedRow = await prisma.claimLink.findUniqueOrThrow({ where: { id: lapsed.id }, select: { status: true, deliveredAmount: true, tranches: { select: { index: true, status: true, claimedAt: true }, orderBy: { index: 'asc' } } } })
  check('with the other tranche lapsed, the last claimable tranche completes the link for the amount delivered', lapsedSubmit.kind === 'ok' &&
    lapsedRow.status === 'CLAIMED' && lapsedRow.deliveredAmount?.toString() === '1.25' && lapsedRow.tranches[0]?.status === 'ACTIVE', JSON.stringify(lapsedRow))
  check('a tranche claimed without a ledger time keeps claimedAt empty rather than app time', lapsedRow.tranches[1]?.claimedAt === null, JSON.stringify(lapsedRow.tranches))

  // Assigned wallet: each tranche's on-chain claimants must be the wallet from unlock to expiry, and the sender after.
  const wallet = Keypair.random().publicKey()
  const bound = await vestingLink({ firstUnlock: unlockAt, wallet })
  const epoch = (d: Date) => String(Math.floor(d.getTime() / 1000))
  const claimants = (unlock: Date) => [
    { destination: wallet, predicate: { and: [{ not: { abs_before_epoch: epoch(unlock) } }, { abs_before_epoch: epoch(expiresAt) }] } },
    { destination: bound.sender, predicate: { not: { abs_before_epoch: epoch(expiresAt) } } },
  ]
  const walletOk = await loadClaimable(bound.key, present('1.2500000', claimants(unlockAt)), at(unlockAt))
  check('an assigned-wallet tranche with matching unlock and expiry predicates loads', walletOk.kind === 'ok', JSON.stringify(walletOk).slice(0, 160))
  const walletBad = await loadClaimable(bound.key, present('1.2500000', claimants(new Date(unlockAt.getTime() - 60_000))), at(unlockAt))
  check('one whose on-chain unlock differs from the row is refused', walletBad.kind === 'conflict', JSON.stringify(walletBad).slice(0, 160))
}

async function main(): Promise<void> {
  try {
    await resolveIsIdentical()
    await limitsAreSeparate()
    await staleRowsAreRefused()
    await submitBindsToItsLink()
    await vestingClaims()
  } finally {
    await prisma.$disconnect()
    await stopNetworkFixture()
    redis.disconnect()
  }
  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

void main()
