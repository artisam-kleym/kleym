/**
 * Reconciliation. SPEC.md §3.5, §7.2.
 *
 * "The database is a cache and an index. It is never the authority on whether
 * money moved." This job is what makes that operational — and it is the
 * mechanism that catches every bug in the rest of the system, so it has to be
 * conservative about what it concludes.
 *
 * Every disagreement resolves in the chain's favour, with one exception: a row
 * saying CLAIMED whose balance is STILL on the ledger is not auto-corrected.
 * That direction cannot be explained by a claim Kleym missed — it means Kleym
 * recorded money as moved when it did not, and quietly rewriting the row would
 * erase the evidence of whichever bug produced it.
 *
 * The ledger reads are injectable throughout. That is not a testing
 * convenience: without it every check here passes whenever Horizon is
 * unreachable, which is the false-pass shape #31's review caught.
 */
import Decimal from 'decimal.js'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db/client'
import { redisPassCursor, type PassCursor } from '@/lib/queue/pass-cursor'
import { recordPassReport, type PassReportSink } from '@/lib/queue/pass-report'
import { RECONCILE_INTERVAL_MS } from '@/lib/queue/schedule'
import { logger } from '@/lib/config/logger'
import { horizon, loadClaimableBalance } from '@/lib/stellar/horizon'
import { announceDueReclaims } from './suspend'
import { recordClaimValuation } from './valuations'
import { settleVestingLinks } from './reclaim'
import { ledgerSettlementTime } from '@/lib/stellar/settlement-time'

export type FindingKind =
  | 'claimed_on_chain'
  | 'reclaimed_on_chain'
  | 'critical_still_on_ledger'
  /** The ledger's amount differs from the link's row (#73). */
  | 'amount_mismatch'
  | 'unresolved'

export interface BalanceDisposal {
  /** Who took it, per the ledger. Whether that is the sender is the CALLER's call, against the campaign. */
  claimant: string
  transactionHash: string
  /** Closing time of the ledger containing the disposal operation. */
  claimedAt: Date
}

/**
 * How a balance left the ledger, read from its operation history.
 *
 * SPEC.md §7.2 step 3. Returns null when the history does not answer — Horizon
 * indexes operations slightly behind the ledger, so "no claim op yet" and
 * "never claimed" look identical for a few seconds. Guessing between them is
 * how a live link gets marked CLAIMED.
 */
export type DisposalReader = (balanceId: string) => Promise<BalanceDisposal | null>

export const readDisposal: DisposalReader = async (balanceId) => {
  let operations
  try {
    operations = await horizon().operations().forClaimableBalance(balanceId).limit(200).call()
  } catch (error) {
    /*
     * A 404 here is an ANSWER, not a failure: Horizon returns one for a
     * balance it has no operation history for, which is what an ID that never
     * existed — or one not yet indexed — looks like. Left to throw, it aborted
     * the whole run, so a single unreconcilable row disabled reconciliation
     * for every other campaign. Observed against testnet, not reasoned about.
     */
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return null
    throw error
  }

  const claim = operations.records.find((record) => record.type === 'claim_claimable_balance')
  if (!claim) return null

  const claimant = (claim as unknown as { claimant?: string }).claimant
  if (!claimant) return null

  const claimedAt = ledgerSettlementTime(claim.created_at)
  if (!claimedAt) return null
  return { claimant, transactionHash: claim.transaction_hash, claimedAt }
}

export interface ReconcileDeps {
  loadBalance: typeof loadClaimableBalance
  readDisposal: DisposalReader
}

const LIVE: ReconcileDeps = { loadBalance: loadClaimableBalance, readDisposal }

export interface ReconcileReport {
  campaignsChecked: number
  linksChecked: number
  corrected: number
  critical: number
  unresolved: number
  /**
   * Links a scheduled pass left for the next one, because it hit
   * `RECONCILE_PASS_LIMIT` first. Zero from `reconcileCampaign`, which is
   * unbounded. Non-zero is reported, not hidden — see `reconcileAll`.
   */
  remaining: number
}

const emptyReport = (): ReconcileReport => ({
  campaignsChecked: 0,
  linksChecked: 0,
  corrected: 0,
  critical: 0,
  unresolved: 0,
  remaining: 0,
})

/** Records a finding, or refreshes the one already open for this link and kind. */
async function record(
  linkId: string,
  campaignId: string,
  kind: FindingKind,
  severity: 'info' | 'warn' | 'error',
  detail: string,
): Promise<void> {
  await prisma.reconciliationFinding.upsert({
    where: { linkId_kind: { linkId, kind } },
    create: { linkId, campaignId, kind, severity, detail },
    // `lastSeenAt` is @updatedAt, so a re-run refreshes rather than duplicates.
    // §10.13 asks that a second run add no noise; an append-only table is noise.
    update: { severity, detail, resolvedAt: null },
  })
}

/** Marks any open finding for this link resolved, so the report stays current. */
async function resolveFindings(linkId: string): Promise<void> {
  await prisma.reconciliationFinding.updateMany({
    where: { linkId, resolvedAt: null },
    data: { resolvedAt: new Date() },
  })
}

/**
 * Reconciles one campaign.
 *
 * Exported so `/admin/reconciliation`'s manual trigger runs THIS code and not a
 * second implementation that drifts from it (acceptance criterion 7).
 */
export async function reconcileCampaign(
  campaignId: string,
  deps: ReconcileDeps = LIVE,
): Promise<ReconcileReport> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, senderPublicKey: true },
  })
  if (!campaign) return emptyReport()

  /*
   * Only links whose batch confirmed. A PENDING link has no balanceId, so
   * there is nothing on the ledger to disagree with — and a FAILED link never
   * had a balance at all.
   */
  const links = await prisma.claimLink.findMany({
    where: { campaignId, ...ON_LEDGER },
    select: LINK_SELECT,
  })

  const report = { ...emptyReport(), campaignsChecked: 1 }
  await reconcileLinks(links.map((link) => ({ ...link, campaign })), deps, report)
  return report
}

const LINK_SELECT = {
  id: true, balanceId: true, status: true, claimedBy: true, claimTxHash: true, campaignId: true, amount: true,
  // Vesting (D1, #162): each part is its own balance; the link's own balanceId stays null.
  tranches: { where: { balanceId: { not: null } }, orderBy: { index: 'asc' }, select: { id: true, index: true, balanceId: true, status: true, amount: true } },
} as const

/**
 * Links with something on the ledger to disagree with: a confirmed balance,
 * or (vesting, D1) at least one confirmed part.
 */
const ON_LEDGER = {
  OR: [{ balanceId: { not: null } }, { tranches: { some: { balanceId: { not: null } } } }],
} satisfies Prisma.ClaimLinkWhereInput

/** Walks a list of links, isolating each one's failure. Shared by both entry points. */
async function reconcileLinks(
  links: (LinkRow & { campaign: { senderPublicKey: string } })[],
  deps: ReconcileDeps,
  report: ReconcileReport,
): Promise<void> {
  report.linksChecked += links.length

  for (const link of links) {
    const campaignId = link.campaignId
    /*
     * One link's failure must not abort the run.
     *
     * Reconciliation is the mechanism that catches every other bug in the
     * system, so a single unreadable row taking the whole job down is the
     * worst possible failure mode: the thing that would have told you
     * something is wrong is the thing that stopped running. Each link is
     * isolated, counted as unresolved, and re-read next time.
     */
    try {
      await reconcileLink(link, link.campaign, campaignId, deps, report)
    } catch (error) {
      report.unresolved += 1
      logger.error(
        { linkId: link.id, campaignId, reason: error instanceof Error ? error.message : 'unknown' },
        'could not reconcile this link; continuing with the rest',
      )
      await record(
        link.id,
        campaignId,
        'unresolved',
        'warn',
        'This link could not be read against the ledger on the last run. Re-checked on the next one.',
      )
    }
  }
}

interface LinkRow {
  id: string
  campaignId: string
  balanceId: string | null
  status: string
  claimedBy: string | null
  claimTxHash: string | null
  /** The row's own amount (#73); compared against the ledger's. */
  amount: { toString(): string }
  /** Vesting (D1): the link's confirmed parts. Empty for a single-payout link. */
  tranches: TrancheRow[]
}

interface TrancheRow {
  id: string
  index: number
  balanceId: string | null
  status: string
  amount: { toString(): string }
}

/** One link, against the ledger. Extracted so a failure can be isolated. */
async function reconcileLink(
  link: LinkRow,
  campaign: { senderPublicKey: string },
  campaignId: string,
  deps: ReconcileDeps,
  report: ReconcileReport,
): Promise<void> {
  if (link.tranches.length > 0) return reconcileVestingLink(link, campaign, campaignId, deps, report)
  {
    const onLedger = await deps.loadBalance(link.balanceId!)

    if (onLedger) {
      /*
       * THE CRITICAL CASE. The row says the money moved; the ledger says it
       * did not. Not auto-corrected (SPEC.md §7.2 step 5) — this direction
       * cannot be a claim Kleym merely missed, so rewriting the row would
       * destroy the evidence of whatever produced it.
       */
      if (link.status === 'CLAIMED' || link.status === 'RECLAIMED') {
        report.critical += 1
        logger.error(
          { linkId: link.id, campaignId, status: link.status, balanceId: link.balanceId },
          'CRITICAL: link is recorded as settled but its balance is still on the ledger',
        )
        await record(
          link.id,
          campaignId,
          'critical_still_on_ledger',
          'error',
          `Row says ${link.status} but the balance is still on the ledger. Not corrected automatically — investigate before changing it.`,
        )
        return
      }

      /*
       * Unclaimed on both sides — but is it the SAME money? A balance whose
       * ledger amount differs from its row (#73) is a claim that will fail on
       * TX2 (`op_underfunded` or `op_invalid_limit`, see loadClaimable) and a
       * sign that what was funded is not what was registered. Not corrected:
       * the ledger is authoritative about the money, but the row is the
       * sender's stated intent, and only a person can say which was wrong.
       */
      const rowAmount = new Decimal(link.amount.toString())
      if (!rowAmount.equals(new Decimal(onLedger.amount))) {
        report.critical += 1
        logger.error(
          { linkId: link.id, campaignId, expected: rowAmount.toFixed(), onChain: onLedger.amount },
          'CRITICAL: ledger amount does not match the link row',
        )
        await record(
          link.id,
          campaignId,
          'amount_mismatch',
          'error',
          `The ledger holds ${onLedger.amount} for this link but the row says ${rowAmount.toFixed()}. Not corrected automatically — the claim will fail until this is resolved.`,
        )
        return
      }

      // Row and ledger agree that it is unclaimed, and on how much. Nothing to do.
      await resolveFindings(link.id)
      return
    }

    /* The balance is gone. Already recorded as settled? Then we agree. */
    if (link.status === 'CLAIMED' || link.status === 'RECLAIMED') {
      await resolveFindings(link.id)
      return
    }

    /* Gone from the ledger, still ACTIVE here. Find out who took it. */
    const disposal = await deps.readDisposal(link.balanceId!)

    if (!disposal) {
      /*
       * Horizon indexes operations slightly behind the ledger, so "not yet
       * indexed" and "never claimed" look the same for a few seconds. Re-read
       * next run rather than guess — this is exactly the mid-flight claim
       * acceptance criterion 6 is about.
       */
      report.unresolved += 1
      logger.warn(
        { linkId: link.id, campaignId, balanceId: link.balanceId },
        'balance is gone from the ledger but its claim operation is not indexed yet',
      )
      await record(
        link.id,
        campaignId,
        'unresolved',
        'warn',
        'The balance has left the ledger but its claim operation is not indexed yet. Re-checked on the next run.',
      )
      return
    }

    /*
     * The SENDER taking it back is a reclaim; anyone else is a claim. Compared
     * against the campaign's own sender key, not inferred from timing — a
     * reclaim before expiry would be a bug worth seeing rather than relabelling.
     */
    const reclaimed = disposal.claimant === campaign.senderPublicKey
    const status = reclaimed ? 'RECLAIMED' : 'CLAIMED'

    await prisma.claimLink.update({
      where: { id: link.id },
      data: {
        status,
        claimedBy: disposal.claimant,
        claimTxHash: disposal.transactionHash,
        claimedAt: disposal.claimedAt,
        ledgerSettledAt: disposal.claimedAt,
        observedAt: new Date(),
      },
    })
    report.corrected += 1
    // The corrected movement reaches the journal too (#80): valued at its time, fee unknown so no fee line.
    // Best-effort like the submit paths; the hourly pass creates the row if this fails.
    await recordClaimValuation(link.id, null).catch((error: unknown) =>
      logger.error({ linkId: link.id, reason: error instanceof Error ? error.message : 'unknown' }, 'valuation could not be recorded for a reconciled link'),
    )

    /*
     * Close anything else open for this link BEFORE recording the outcome.
     * A link that was `unresolved` on an earlier run is now settled, and
     * leaving that finding open would keep it on the drift report forever —
     * a report that never empties is one nobody reads.
     */
    await resolveFindings(link.id)

    logger.warn(
      { linkId: link.id, campaignId, status, hash: disposal.transactionHash },
      'drift corrected in the chain’s favour',
    )
    await record(
      link.id,
      campaignId,
      reclaimed ? 'reclaimed_on_chain' : 'claimed_on_chain',
      'warn',
      `The ledger shows this ${reclaimed ? 'reclaimed by the sender' : 'claimed'} in ${disposal.transactionHash}. The row said ACTIVE and has been corrected.`,
    )
  }
}

/** Part numbers for a finding's detail: "part 2", "parts 2 and 3". */
function partsWords(indexes: number[]): string {
  const sorted = [...indexes].sort((a, b) => a - b)
  if (sorted.length === 1) return `part ${sorted[0]}`
  return `parts ${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)}`
}

/**
 * Vesting (D1, #162): one link, part by part, against the ledger.
 *
 * Each part is judged exactly as a single-payout balance is: a part recorded
 * as settled whose balance is still on the ledger is CRITICAL and left alone;
 * a part whose ledger amount differs from its row is CRITICAL; a part gone
 * from the ledger while ACTIVE here is corrected from its claim operation, to
 * CLAIMED (anyone but the sender) or RECLAIMED (the sender), with the ledger's
 * hash and time; and a part whose operation is not indexed yet is re-read next
 * run. Findings stay one per link and kind, naming the parts.
 *
 * The link then follows its parts: once no part can still reach the
 * recipient, it settles the way the claim and reclaim paths settle it
 * (`settleVestingLinks`). A part claimed outside Kleym records the claimant
 * the ledger names.
 */
async function reconcileVestingLink(
  link: LinkRow,
  campaign: { senderPublicKey: string },
  campaignId: string,
  deps: ReconcileDeps,
  report: ReconcileReport,
): Promise<void> {
  const critical: number[] = []
  const mismatched: { index: number; ledger: string; row: string }[] = []
  const unresolved: number[] = []
  const claimed: { index: number; hash: string }[] = []
  const reclaimed: { index: number; hash: string }[] = []
  const claimants = new Map<string, string>()

  for (const part of link.tranches) {
    const onLedger = await deps.loadBalance(part.balanceId!)
    const settled = part.status === 'CLAIMED' || part.status === 'RECLAIMED'
    if (onLedger) {
      if (settled) { critical.push(part.index); continue }
      const rowAmount = new Decimal(part.amount.toString())
      if (!rowAmount.equals(new Decimal(onLedger.amount))) mismatched.push({ index: part.index, ledger: onLedger.amount, row: rowAmount.toFixed() })
      continue
    }
    if (settled) continue

    const disposal = await deps.readDisposal(part.balanceId!)
    if (!disposal) { unresolved.push(part.index); continue }

    const bySender = disposal.claimant === campaign.senderPublicKey
    // Only a part still open here is rewritten: a concurrent claim or reclaim that recorded it first wins.
    const { count } = await prisma.claimTranche.updateMany({
      where: { id: part.id, status: { notIn: ['CLAIMED', 'RECLAIMED'] } },
      data: bySender
        ? { status: 'RECLAIMED', reclaimTxHash: disposal.transactionHash, reclaimedAt: disposal.claimedAt }
        : { status: 'CLAIMED', claimTxHash: disposal.transactionHash, claimedAt: disposal.claimedAt },
    })
    if (!count) continue
    report.corrected += 1
    if (bySender) reclaimed.push({ index: part.index, hash: disposal.transactionHash })
    else { claimed.push({ index: part.index, hash: disposal.transactionHash }); claimants.set(disposal.transactionHash, disposal.claimant) }
    logger.warn(
      { linkId: link.id, campaignId, tranche: part.index, status: bySender ? 'RECLAIMED' : 'CLAIMED', hash: disposal.transactionHash },
      'tranche drift corrected in the chain’s favour',
    )
  }

  // The link follows its parts. Both rules are idempotent and touch only ACTIVE or EXPIRED links.
  if (claimed.length || reclaimed.length) {
    await settleVestingLinks(campaignId, { linkIds: [link.id], claimants })
    await settleVestingLinks(campaignId, { linkIds: [link.id], claimants, lapsed: true })
  }

  if (critical.length) {
    report.critical += 1
    logger.error({ linkId: link.id, campaignId, tranches: critical }, 'CRITICAL: tranche is recorded as settled but its balance is still on the ledger')
  }
  if (mismatched.length) {
    report.critical += 1
    logger.error({ linkId: link.id, campaignId, tranches: mismatched.map((m) => m.index) }, 'CRITICAL: ledger amount does not match the tranche row')
  }
  if (unresolved.length) {
    report.unresolved += 1
    logger.warn({ linkId: link.id, campaignId, tranches: unresolved }, 'tranche balance is gone from the ledger but its claim operation is not indexed yet')
  }

  const findings: { kind: FindingKind; severity: 'warn' | 'error'; detail: string }[] = []
  if (critical.length) findings.push({ kind: 'critical_still_on_ledger', severity: 'error',
    detail: `${partsWords(critical)} of this split prize ${critical.length === 1 ? 'is' : 'are'} recorded as settled but still on the ledger. Not corrected automatically — investigate before changing it.` })
  if (mismatched.length) findings.push({ kind: 'amount_mismatch', severity: 'error',
    detail: mismatched.map((m) => `The ledger holds ${m.ledger} for part ${m.index} but the row says ${m.row}.`).join(' ') + ' Not corrected automatically — the claim will fail until this is resolved.' })
  if (unresolved.length) findings.push({ kind: 'unresolved', severity: 'warn',
    detail: `${partsWords(unresolved)} of this split prize left the ledger but the claim operation is not indexed yet. Re-checked on the next run.` })
  if (claimed.length) findings.push({ kind: 'claimed_on_chain', severity: 'warn',
    detail: `The ledger shows ${partsWords(claimed.map((c) => c.index))} of this split prize claimed in ${[...new Set(claimed.map((c) => c.hash))].join(', ')}. The rows said ACTIVE and have been corrected.` })
  if (reclaimed.length) findings.push({ kind: 'reclaimed_on_chain', severity: 'warn',
    detail: `The ledger shows ${partsWords(reclaimed.map((c) => c.index))} of this split prize reclaimed by the sender in ${[...new Set(reclaimed.map((c) => c.hash))].join(', ')}. The rows said ACTIVE and have been corrected.` })

  /*
   * Close what no longer holds, keep what does. Unlike a single balance, one
   * run can find several things about one link, so open findings of the kinds
   * seen now stay open (refreshed) and only the others are resolved. A
   * correction from an earlier run stays on the report until someone reads
   * it, as for single-payout links, unless the link is now clean.
   */
  const current = findings.map((f) => f.kind)
  const keep = findings.length === 0 ? [] : [...current, 'claimed_on_chain', 'reclaimed_on_chain']
  await prisma.reconciliationFinding.updateMany({
    where: { linkId: link.id, resolvedAt: null, kind: { notIn: keep } },
    data: { resolvedAt: new Date() },
  })
  for (const finding of findings) await record(link.id, campaignId, finding.kind, finding.severity, finding.detail)
}

/**
 * Links one scheduled pass will read before stopping.
 *
 * A pass is one serial Horizon read per link, on a `*\/5 * * * *` schedule.
 * At `MAX_LINKS_PER_CAMPAIGN` (10,000 — a supported number) an unbounded pass
 * cannot finish inside its own interval, so the queue runs continuously and
 * permanently behind, and nothing says so. Bounding it turns that into a
 * visible number: `remaining` in the report, and a WARN when it is non-zero.
 * The cursor makes the next pass pick up where this one stopped, so the whole
 * set is still covered — just across passes rather than within one.
 */
export const RECONCILE_PASS_LIMIT = 1_000

/** See lib/queue/pass-cursor.ts for why this is in Redis and not a column. */
const cursorForScheduledPass = redisPassCursor('reconcile:cursor')

export interface PassOptions {
  limit?: number
  cursor?: PassCursor
  /** Where the pass report goes; Redis by default, a no-op or memory sink in scripts. */
  report?: PassReportSink
}

const LIVE_CAMPAIGN: Prisma.CampaignWhereInput = { status: { in: ['ACTIVE', 'PARTIAL', 'EXPIRED'] } }

/**
 * One scheduled pass over every campaign that could still have live balances.
 *
 * Reads at most `limit` links in id order (cuids are time-ordered, so that is
 * oldest-first), starting after wherever the previous pass stopped, and
 * wraps to the top once it reaches the end. Whatever it did not reach is
 * counted in `remaining` and logged — a pass that quietly never finishes is
 * reconciliation that is permanently behind with nobody told.
 */
export async function reconcileAll(
  deps: ReconcileDeps = LIVE,
  { limit = RECONCILE_PASS_LIMIT, cursor = cursorForScheduledPass, report: sink = recordPassReport }: PassOptions = {},
): Promise<ReconcileReport> {
  const candidate: Prisma.ClaimLinkWhereInput = { campaign: LIVE_CAMPAIGN, ...ON_LEDGER }
  const page = (where: Prisma.ClaimLinkWhereInput) =>
    prisma.claimLink.findMany({
      where,
      orderBy: { id: 'asc' },
      take: limit,
      select: { ...LINK_SELECT, campaign: { select: { senderPublicKey: true } } },
    })

  const after = await cursor.get()
  let links = await page(after ? { ...candidate, id: { gt: after } } : candidate)

  // Past the end of the set: wrap to the top rather than doing nothing.
  if (links.length === 0 && after) links = await page(candidate)

  const report = emptyReport()
  report.campaignsChecked = new Set(links.map((link) => link.campaignId)).size
  await reconcileLinks(links, deps, report)

  const last = links.at(-1)
  if (links.length < limit || !last) {
    // Reached the end. Next pass starts from the top.
    await cursor.set(null)
  } else {
    report.remaining = await prisma.claimLink.count({ where: { ...candidate, id: { gt: last.id } } })
    await cursor.set(report.remaining > 0 ? last.id : null)
  }

  if (report.remaining > 0) {
    logger.warn(
      { linksChecked: report.linksChecked, remaining: report.remaining, limit },
      'reconciliation pass hit its limit before the end of its candidate set; the rest continue next run',
    )
  }
  // On the admin page as well as in the log — see lib/queue/pass-report.ts.
  await sink({
    job: 'reconcile',
    finishedAt: new Date().toISOString(),
    checked: report.linksChecked,
    remaining: report.remaining,
    limit,
    intervalMs: RECONCILE_INTERVAL_MS,
  })

  return report
}

export interface ExpiryReport {
  linksExpired: number
  campaignsExpired: number
  /** Suspended campaigns (#72) whose scheduled reclaim came due in this pass. */
  reclaimsDue: number
}

/**
 * Marks past-expiry links and campaigns EXPIRED, which is what makes reclaim
 * available. SPEC.md §7.1.
 *
 * Only ACTIVE links: a CLAIMED one is settled, and a PENDING or FAILED one
 * never had a balance to return. Expiring those would tell the reclaim job
 * (#13) to go looking for money that was never there.
 */
export async function sweepExpired(now: Date = new Date()): Promise<ExpiryReport> {
  const expired = await prisma.campaign.findMany({
    where: { expiresAt: { lte: now }, status: { in: ['ACTIVE', 'PARTIAL', 'CREATING'] } },
    select: { id: true },
  })
  // Runs even when nothing newly expired: a campaign suspended AFTER the
  // sweep that expired it still has a scheduled reclaim to announce.
  const { reclaimsDue } = await announceDueReclaims(now)

  if (expired.length === 0) return { linksExpired: 0, campaignsExpired: 0, reclaimsDue }

  const ids = expired.map((campaign) => campaign.id)

  const [links, campaigns] = await prisma.$transaction([
    prisma.claimLink.updateMany({
      where: { campaignId: { in: ids }, status: 'ACTIVE' },
      data: { status: 'EXPIRED' },
    }),
    prisma.campaign.updateMany({ where: { id: { in: ids } }, data: { status: 'EXPIRED' } }),
  ])

  if (links.count > 0 || campaigns.count > 0) {
    logger.info(
      { linksExpired: links.count, campaignsExpired: campaigns.count },
      'expiry sweep completed',
    )
  }

  return { linksExpired: links.count, campaignsExpired: campaigns.count, reclaimsDue }
}

/** The open drift report `/admin/reconciliation` renders. */
export async function openFindings() {
  return prisma.reconciliationFinding.findMany({
    where: { resolvedAt: null },
    /*
     * Critical first, then oldest — the ones that have been open longest.
     *
     * `severity` is an enum declared in that order (schema.prisma), and
     * Postgres sorts an enum by declaration order, so `asc` here means "as
     * declared". It used to be a String with `desc`, which sorted 'warn'
     * above 'error' and put every critical at the bottom of the table.
     */
    orderBy: [{ severity: 'asc' }, { firstSeenAt: 'asc' }],
    select: {
      id: true, kind: true, severity: true, detail: true,
      firstSeenAt: true, lastSeenAt: true,
      link: { select: { id: true, ephemeralPublicKey: true, status: true, balanceId: true, amount: true } },
      campaign: { select: { id: true, name: true, amountPerLink: true, assetCode: true } },
    },
  })
}

/** Total value sitting behind unresolved findings, for the admin summary. */
export function findingsValue(
  findings: { link: { amount: unknown } }[],
): string {
  // Decimal, not Number. AGENT.md §4.1 — this is money on a page someone acts on.
  // Each LINK's amount (#73), not the campaign default.
  return findings
    .reduce((total, finding) => total.plus(new Decimal(String(finding.link.amount))), new Decimal(0))
    .toFixed()
}
