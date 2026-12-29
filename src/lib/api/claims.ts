/**
 * The claim flow, server side. SPEC.md §3.3, §6.4.
 *
 * This is the only place Kleym signs on a recipient's behalf, and the only
 * place SPONSOR_SECRET_KEY is used. It reads the LEDGER, not the database, for
 * every fact a transaction depends on (AGENT.md §4.2): a stale ACTIVE row is
 * not authorisation to build a claim.
 *
 * No seed arrives here. The client sends the ephemeral PUBLIC key, derived in
 * the browser from the URL fragment.
 */
import { Account, Asset, StrKey, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import Decimal from 'decimal.js'
import { z } from 'zod'
import { prisma } from '@/lib/db/client'
import { env } from '@/lib/config/env'
import { campaignContextProblem, stellarContextProblem } from '@/lib/stellar/context'
import { logger } from '@/lib/config/logger'
import { assetOf, hasTrustline, horizon, accountExists, loadClaimableBalance, sponsorSpendable, recipientReadiness } from '@/lib/stellar/horizon'
import { buildClaim, buildMaterialise, deliveredAsset, signAsSponsor, type ClaimContext, type Conversion } from '@/lib/stellar/claim'
import { QUOTE_MISSED_CODES, assetFields, parseAssetRef, quoteStrictSend, type Quote, type QuoteReader } from '@/lib/stellar/receive-as'
import { checkMemo, memoOf, type DepositMemo } from '@/lib/stellar/memo'
import type { ClaimConflictReason } from '@/lib/claim/problem-types'
import { sponsorFor, sponsorSecret } from '@/lib/stellar/sponsors'
import { alert } from '@/lib/alerts'
import { observedClaim } from '@/lib/observability/claims'
import { trackClaim } from '@/lib/analytics/server'
import { emitWebhook } from '@/lib/webhooks/emit'
import { policyFromRow, type ClaimPolicy } from './claim-policy'
import type { ClaimPolicy as ClaimPolicyRow, LedgerAttempt, Prisma } from '@/generated/prisma/client'
import { recordAudit } from './audit'
import { recordClaimValuation } from './valuations'
import { feeChargedOf } from '@/lib/stellar/fees'
import { issueReceipt } from './receipts'
import { enqueueReceipt } from '@/lib/queue/email'
import { executeAttempt, hasSignature, lookupAttempt, parseAttempt, prepareAttempt, type AttemptLookup } from '@/lib/stellar/attempts'
import { SourceCoordinationError } from '@/lib/stellar/source-coordination'
import { ledgerSettlementTime } from '@/lib/stellar/settlement-time'
import { scheduleView, trancheState, type ScheduleEntry } from '@/lib/campaign/tranches'
import { typedAddressRefusal } from '@/lib/claim/typed-address'

const PUBLIC_KEY = /^G[A-Z2-7]{55}$/

export const materialiseSchema = z
  .object({
    ephemeralPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)'),
    /** Typed address (#163): checked against the ledger before TX1 is built. Covered by the prepare proof. */
    recipientPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)')
      .refine((key) => StrKey.isValidEd25519PublicKey(key), 'must be a valid Stellar public key').optional(),
  })
  .strict()

/** Receive-as (#74): the asset the recipient chose, by code and issuer — never a price. */
export const receiveAsSchema = z
  .object({
    assetCode: z.string().regex(/^[A-Za-z0-9]{1,12}$/),
    assetIssuer: z.string().regex(PUBLIC_KEY).nullable(),
    /**
     * The floor the page SHOWED the recipient, from an earlier quote. The
     * envelope is bound to the higher of this and the fresh bound, and if the
     * fresh quote cannot meet it the claim is refused (`quote-missed`) rather
     * than filled below what was promised. Never a price the page invents —
     * a higher floor only ever makes the claim fail.
     */
    destMin: z.string().regex(/^\d+(\.\d{1,7})?$/).optional(),
  })
  .strict()

/** Exchange deposit (#75): typed and bounded by `checkMemo` before anything is built. */
export const memoSchema = z
  .object({
    type: z.enum(['id', 'text', 'hash']),
    value: z.string().min(1).max(128),
  })
  .strict()

export const claimSchema = z
  .object({
    ephemeralPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)'),
    recipientPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)')
      .refine((key) => StrKey.isValidEd25519PublicKey(key), 'must be a valid Stellar public key'),
    receiveAs: receiveAsSchema.optional(),
    /** Present when claiming to an exchange or custodian account (#75). */
    memo: memoSchema.optional(),
    /** Typed address (#163): the recipient cannot sign, so the account is re-checked and nothing may need its signature. */
    typed: z.literal(true).optional(),
  })
  .strict()

export const quoteSchema = z
  .object({
    ephemeralPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)'),
    receiveAs: receiveAsSchema,
  })
  .strict()

export const submitSchema = z
  .object({
    ephemeralPublicKey: z.string().regex(PUBLIC_KEY, 'must be a Stellar public key (G…)'),
    signedXdr: z.string().min(1),
    /** Which transaction this is, so submit records the right outcome. */
    phase: z.enum(['materialise', 'claim']),
  })
  .strict()

export type Outcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'not-found' }
  | { kind: 'conflict'; detail: string; reason?: ClaimConflictReason }
  | { kind: 'unavailable'; detail: string }

/** `reason` is the discriminator the page reads; the detail is for a person. */
const conflict = (detail: string, reason?: ClaimConflictReason) => ({
  kind: 'conflict' as const,
  detail,
  ...(reason ? { reason } : {}),
})

/**
 * What `/api/claims/resolve` may say about a link.
 *
 * The SAME shape for every outcome, including "no such link". SPEC.md §6.4:
 * differential responses let an attacker walk the keyspace and find live links,
 * and a live link is a bearer instrument (§12).
 */
export interface ResolvedLink {
  status: 'claimable' | 'unavailable'
  assetCode: string | null
  assetIssuer: string | null
  amount: string | null
  senderName: string | null
  expiresAt: string | null
  network: string | null
  /** True when the link was emailed and a code is required. */
  otpRequired: boolean
  /**
   * Who may claim (#79): `open`, `code`, `email` or `passkey`. A single
   * non-null value on a claimable link — and `open` on EVERY unavailable
   * answer, whatever the campaign's real policy, so the field cannot tell an
   * unknown key from a policy-bound one (SPEC.md §6.4).
   */
  policy: ClaimPolicy
  recipientPublicKey?: string | null
  /** PASSKEY policy: a device is already bound, so the page asserts rather than registers. False on every unavailable answer. */
  passkeyBound: boolean
  /** Receive-as (#74): assets the sender lets this recipient convert into. Empty when not offered. */
  receiveAs: { assetCode: string; assetIssuer: string | null }[]
  /** Exchange deposit (#75): may this recipient claim to an address plus a memo? */
  exchangeDeposit: boolean
  /**
   * Vesting (D1): each tranche's amount, unlock time and state, in order.
   * Empty for a single-payout link and on EVERY unavailable answer.
   */
  schedule: ScheduleEntry[]
}

/** Every field null, `unavailable`. Unknown, expired and claimed all land here. */
export function unavailableLink(): ResolvedLink {
  return {
    status: 'unavailable',
    assetCode: null,
    assetIssuer: null,
    amount: null,
    senderName: null,
    expiresAt: null,
    network: null,
    // False, never null: an unavailable answer must not vary in SHAPE either.
    otpRequired: false,
    // `open`, never null and never the real policy, for the same reason.
    policy: 'open',
    passkeyBound: false,
    // Empty, never null, for the same reason.
    receiveAs: [],
    exchangeDeposit: false,
    // Empty, never null, for the same reason.
    schedule: [],
  }
}

/** The campaign's allow-list as assets, dropping anything a stored ref cannot parse. */
function receiveAsAssets(refs: string[]): Asset[] {
  return refs.map(parseAssetRef).filter((asset): asset is Asset => asset !== null)
}

/**
 * Link metadata for the claim page.
 *
 * Deliberately does NOT consult the ledger. Resolve is the unauthenticated,
 * high-volume endpoint an enumerator would hit, and a Horizon round trip per
 * call is both a performance problem and a timing signal — a key that exists
 * would answer measurably slower than one that does not. The ledger check
 * belongs on prepare, which is where a transaction actually gets built.
 */
async function resolveLinkUnobserved(ephemeralPublicKey: string): Promise<ResolvedLink> {
  const link = await prisma.claimLink.findUnique({
    where: { ephemeralPublicKey },
    select: {
      status: true,
      recipientPublicKey: true,
      amount: true,
      suspendedAt: true,
      delivery: { select: { id: true } },
      passkey: { select: { id: true } },
      tranches: { select: { index: true, amount: true, unlockAt: true, expiresAt: true, status: true } },
      campaign: {
        select: {
          name: true, network: true, assetCode: true, assetIssuer: true,
          expiresAt: true, status: true, suspendedAt: true, receiveAsAssets: true, claimPolicy: true, allowExchangeDeposit: true,
          user: { select: { username: true } },
        },
      },
    },
  })

  if (!link || link.status !== 'ACTIVE') return unavailableLink()
  if (link.campaign.expiresAt.getTime() <= Date.now()) return unavailableLink()
  if (link.campaign.status === 'CANCELLED') return unavailableLink()
  // Suspended (#72): Kleym has stopped participating. The balance is still on
  // the ledger and its holder can still claim it directly — this is the same
  // unavailable answer, not a statement that the funds are gone.
  if (link.suspendedAt || link.campaign.suspendedAt) return unavailableLink()

  /*
   * Vesting (D1): live while some tranche can still reach the recipient. A
   * link whose remaining tranches have all expired answers like any other
   * expired link. Paid in parts, it always arrives as the original asset in
   * a wallet that can sign, so receive-as and exchange deposit are not offered.
   */
  const schedule = scheduleView(link.tranches, new Date())
  const vesting = schedule.length > 0
  if (vesting && !schedule.some((t) => t.state === 'locked' || t.state === 'unlocked')) return unavailableLink()

  return {
    status: 'claimable',
    assetCode: link.campaign.assetCode,
    assetIssuer: link.campaign.assetIssuer,
    // THIS link's amount (#73), not the campaign's default.
    amount: new Decimal(link.amount.toString()).toFixed(),
    senderName: link.campaign.user.username,
    expiresAt: link.campaign.expiresAt.toISOString(),
    network: link.campaign.network,
    /*
     * Only ever true on a CLAIMABLE link. An unavailable answer is byte-for-
     * byte identical whatever the reason (SPEC.md §6.4), so this cannot be
     * used to tell an unknown key from an emailed one — it is visible only to
     * someone already holding a live link, who needs to know a code is coming.
     */
    otpRequired: link.delivery !== null,
    policy: policyFromRow(link.campaign.claimPolicy),
    ...(link.campaign.claimPolicy === 'WALLET' ? { recipientPublicKey: link.recipientPublicKey } : {}),
    passkeyBound: link.passkey !== null,
    receiveAs: vesting ? [] : receiveAsAssets(link.campaign.receiveAsAssets).map(assetFields),
    exchangeDeposit: vesting ? false : link.campaign.allowExchangeDeposit,
    schedule,
  }
}

interface LinkForClaim {
  recipientPublicKey: string | null
  id: string
  /** The first balance this claim takes; `balanceIds` lists them all. */
  balanceId: string
  /** Every balance this claim takes: the link's one balance, or each unlocked tranche (D1). */
  balanceIds: string[]
  /**
   * Vesting (D1): which claim round this is (the number of tranches already
   * claimed, so each round has its own attempt scope) and the tranches it takes.
   */
  vesting: { round: number; tranches: number[] } | null
  campaignId: string
  asset: Asset
  amount: string
  expiresAt: Date
  /** The sponsor this campaign is bound to (#48). */
  sponsorPublicKey: string
  /** Assets the sender allows the recipient to receive as (#74). */
  receiveAs: Asset[]
  /** Whether the sender allows claiming to an exchange address plus memo (#75). */
  exchangeDeposit: boolean
  /** The campaign's claim policy (#79), for rules that depend on it (#163). */
  claimPolicy: string
}

/**
 * Loads the link and re-verifies it against the LEDGER.
 *
 * Every check here is one the database alone would get wrong:
 *
 * - the balance may already have been claimed or reclaimed, leaving an ACTIVE
 *   row pointing at nothing;
 * - the campaign may be past `expiresAt`, which makes the recipient's predicate
 *   unsatisfiable — the network would reject the claim, so refusing here is
 *   telling the truth earlier rather than adding a rule.
 */
export type BalanceLoader = typeof loadClaimableBalance

/** The close time of the latest ledger: the clock tranche unlock predicates are judged by. */
export type LedgerClock = () => Promise<Date>

const latestLedgerTime: LedgerClock = async () => {
  const ledgers = await horizon().ledgers().order('desc').limit(1).call()
  const closedAt = Date.parse(ledgers.records[0]?.closed_at ?? '')
  if (!Number.isFinite(closedAt)) throw new Error('Latest ledger close time unavailable')
  return new Date(closedAt)
}

/** Whole seconds, as the ledger writes an absolute-time predicate. */
const epochOf = (date: Date) => String(Math.floor(date.getTime() / 1000))

type HorizonPredicate = { abs_before?: string; abs_before_epoch?: string; not?: HorizonPredicate; and?: HorizonPredicate[] } | null | undefined

/** Is this Horizon predicate exactly "before `at`"? */
function isBefore(predicate: HorizonPredicate, at: Date): boolean {
  const epoch = epochOf(at)
  return !!predicate && !predicate.not && !predicate.and &&
    (predicate.abs_before_epoch !== undefined ? predicate.abs_before_epoch === epoch : Date.parse(predicate.abs_before ?? '') === Number(epoch) * 1000)
}

/**
 * Do an assigned-wallet balance's claimants say what the link says? Exactly
 * two: the wallet, from `unlockAt` (when set) until `expiresAt`, and the
 * sender from `expiresAt` on — the predicates `claimantsFor` writes.
 */
function walletClaimantsMatch(
  claimants: { destination: string; predicate: unknown }[],
  wallet: string, sender: string, unlockAt: Date | null, expiresAt: Date,
): boolean {
  const recipient = claimants.find((c) => c.destination === wallet)?.predicate as HorizonPredicate
  const reclaim = claimants.find((c) => c.destination === sender)?.predicate as HorizonPredicate
  if (claimants.length !== 2 || !recipient || !reclaim || !isBefore(reclaim.not, expiresAt)) return false
  if (!unlockAt) return isBefore(recipient, expiresAt)
  const parts = recipient.and ?? []
  return parts.length === 2 &&
    parts.some((p) => isBefore(p?.not, unlockAt)) &&
    parts.some((p) => isBefore(p, expiresAt))
}

/** The claim envelope's lifetime (`SIGNING_WINDOW_SECONDS` in lib/stellar/claim.ts). */
const SIGNING_WINDOW_MS = 180_000

/** A UTC time a recipient can read, without depending on the server's locale. */
const readableUtc = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`

/*
 * The ledger read is injectable so this function can be verified without a
 * network. Not a testing convenience: without it, "prepare refuses an expired
 * link" passes whenever Horizon is unreachable, which is a false pass that
 * hides the check being gone. Observed — removing the expiry check below still
 * passed until this was injectable.
 */
export async function loadClaimable(
  ephemeralPublicKey: string,
  loadBalance: BalanceLoader = loadClaimableBalance,
  ledgerNow: LedgerClock = latestLedgerTime,
): Promise<Outcome<LinkForClaim>> {
  const link = await prisma.claimLink.findUnique({
    where: { ephemeralPublicKey },
    select: {
      id: true, status: true, balanceId: true, campaignId: true, amount: true, suspendedAt: true, recipientPublicKey: true,
      tranches: { select: { index: true, amount: true, unlockAt: true, expiresAt: true, balanceId: true, status: true }, orderBy: { index: 'asc' } },
      campaign: {
        select: { network: true, assetCode: true, assetIssuer: true, expiresAt: true, status: true, sponsorPublicKey: true, suspendedAt: true, receiveAsAssets: true, allowExchangeDeposit: true, claimPolicy: true, senderPublicKey: true },
      },
    },
  })

  // 404 for anything not claimable, for the §6.4 reason: prepare must not
  // become the oracle that resolve refuses to be.
  const vesting = (link?.tranches.length ?? 0) > 0
  if (!link || link.status !== 'ACTIVE' || (!link.balanceId && !vesting)) return { kind: 'not-found' }
  if (link.campaign.status === 'CANCELLED') return { kind: 'not-found' }
  if (link.suspendedAt || link.campaign.suspendedAt) return { kind: 'not-found' }

  if ((link.campaign.claimPolicy === 'WALLET') !== !!link.recipientPublicKey) {
    return { kind: 'unavailable', detail: 'This link has inconsistent recipient terms. Contact the sender.' }
  }
  const networkProblem = campaignContextProblem(link.campaign)
  if (networkProblem) return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }

  if (link.campaign.expiresAt.getTime() <= Date.now()) {
    return conflict('This link has expired. The funds return to the sender.', 'expired')
  }

  const providerProblem = await stellarContextProblem(link.campaign)
  if (providerProblem) return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }

  if (vesting) return loadVestingClaim(link, loadBalance, ledgerNow)
  if (!link.balanceId) return { kind: 'not-found' }

  // THE LEDGER, not the row. AGENT.md §4.2.
  const onChain = await loadBalance(link.balanceId)
  if (!onChain) {
    logger.warn(
      { linkId: link.id, campaignId: link.campaignId },
      'link is ACTIVE but its balance is not on the ledger',
    )
    return conflict('This link has already been claimed.', 'already-claimed')
  }

  if (link.recipientPublicKey &&
    !walletClaimantsMatch(onChain.claimants, link.recipientPublicKey, link.campaign.senderPublicKey, null, link.campaign.expiresAt)) {
    return conflict('The on-chain recipient rules do not match this link. Contact the sender.')
  }

  // The campaign's sponsor must still be in the pool; a removed seed is a
  // retryable outage for this campaign, logged for the operator, not a 500.
  const sponsor = sponsorFor(link.campaign.sponsorPublicKey)
  if (!sponsor) {
    logger.error(
      { linkId: link.id, campaignId: link.campaignId, sponsor: link.campaign.sponsorPublicKey },
      'campaign is bound to a sponsor that is no longer in the pool; see docs/sponsor-runbook.md',
    )
    return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }
  }

  /*
   * The LEDGER's amount and asset, not the row's.
   *
   * The record is already in hand, and if the two diverge TX2 fails on the
   * network in a way the recipient cannot act on: `op_underfunded` on the
   * payment when the ledger holds less, or `op_invalid_limit` on the
   * `changeTrust(0)` when it holds more, because an account cannot zero a
   * trustline it still has a balance in. Same reasoning as refusing to defer
   * `op_seq_num_too_far` — the check is cheaper here and the message is honest.
   */
  const asset = assetOf(link.campaign)
  const expectedAsset = asset.isNative() ? 'native' : `${asset.getCode()}:${asset.getIssuer()}`
  // The LINK's row (#73): each link pays its own amount.
  const rowAmount = new Decimal(link.amount.toString())

  if (onChain.asset !== expectedAsset) {
    logger.error(
      { linkId: link.id, campaignId: link.campaignId, expected: expectedAsset, onChain: onChain.asset },
      'ledger asset does not match the campaign',
    )
    return conflict('This link does not match what is on the network. Contact the sender.')
  }

  if (!rowAmount.equals(new Decimal(onChain.amount))) {
    logger.error(
      { linkId: link.id, campaignId: link.campaignId, expected: rowAmount.toFixed(), onChain: onChain.amount },
      'ledger amount does not match the campaign',
    )
    return conflict('This link does not match what is on the network. Contact the sender.')
  }

  return {
    kind: 'ok',
    value: {
      id: link.id,
      recipientPublicKey: link.recipientPublicKey,
      balanceId: link.balanceId,
      balanceIds: [link.balanceId],
      vesting: null,
      campaignId: link.campaignId,
      asset,
      // The LEDGER's amount. It is what TX2 must actually move.
      amount: new Decimal(onChain.amount).toFixed(7),
      expiresAt: link.campaign.expiresAt,
      sponsorPublicKey: sponsor.publicKey,
      receiveAs: receiveAsAssets(link.campaign.receiveAsAssets),
      exchangeDeposit: link.campaign.allowExchangeDeposit,
      claimPolicy: link.campaign.claimPolicy,
    },
  }
}

type VestingRow = {
  id: string
  campaignId: string
  recipientPublicKey: string | null
  tranches: { index: number; amount: { toString(): string }; unlockAt: Date | null; expiresAt: Date; balanceId: string | null; status: string }[]
  campaign: { assetCode: string; assetIssuer: string | null; expiresAt: Date; sponsorPublicKey: string | null; senderPublicKey: string; receiveAsAssets: string[]; allowExchangeDeposit: boolean; claimPolicy: string }
}

/**
 * Vesting (D1): the tranches this claim may take, each re-read from the
 * LEDGER. A tranche is due when the latest closed ledger is at or past its
 * unlock time — the clock its predicate is judged by, so the transaction
 * cannot reach a ledger where the claim would fail `op_cannot_claim`. Before
 * the first unlock nothing is built: the refusal names the unlock time.
 */
async function loadVestingClaim(link: VestingRow, loadBalance: BalanceLoader, ledgerNow: LedgerClock): Promise<Outcome<LinkForClaim>> {
  const now = new Date()
  const live = link.tranches.filter((t) => t.balanceId && trancheState(t, now) !== 'expired' && trancheState(t, now) !== 'claimed')
  if (!live.length) return conflict('This link has expired. The funds return to the sender.', 'expired')

  /*
   * A round whose transaction reached the network but is not recorded yet
   * (a lost response, a process that stopped) must be recorded before the
   * next round starts: the next round would reuse its scope and replace the
   * only copy of the signed bytes the recovery worker needs.
   */
  const round = link.tranches.filter((t) => t.status === 'CLAIMED').length
  const unrecorded = await prisma.ledgerAttempt.count({
    where: { scope: attemptScope('claim', { id: link.id, vesting: { round } }), status: { in: ['SUBMITTED', 'CONFIRMED'] } },
  })
  if (unrecorded) return { kind: 'unavailable', detail: 'Your last claim is still being confirmed. Try again in a minute.' }

  const ledgerTime = await ledgerNow()
  /*
   * Due: unlocked by the ledger's clock and not expiring inside the signing
   * window, so one tranche lapsing mid-signature cannot fail the whole round.
   */
  // The envelope's maxTime runs from the server's clock, which leads the last ledger close by a few seconds.
  const signingDeadline = new Date(Math.max(ledgerTime.getTime(), Date.now()) + SIGNING_WINDOW_MS + 10_000)
  const due = live.filter((t) => trancheState(t, ledgerTime) === 'unlocked' && t.expiresAt > signingDeadline)
  if (!due.length) {
    const next = live.filter((t) => trancheState(t, ledgerTime) === 'locked').map((t) => t.unlockAt!).sort((a, b) => a.getTime() - b.getTime())[0]
    if (!next) return conflict('This link has expired. The funds return to the sender.', 'expired')
    return conflict(`The next part of this prize unlocks on ${readableUtc(next)}. Nothing was sent. Open this same link again after that time.`, 'locked')
  }

  const sponsor = sponsorFor(link.campaign.sponsorPublicKey)
  if (!sponsor) {
    logger.error(
      { linkId: link.id, campaignId: link.campaignId, sponsor: link.campaign.sponsorPublicKey },
      'campaign is bound to a sponsor that is no longer in the pool; see docs/sponsor-runbook.md',
    )
    return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }
  }

  const asset = assetOf(link.campaign)
  const expectedAsset = asset.isNative() ? 'native' : `${asset.getCode()}:${asset.getIssuer()}`
  const taken: { index: number; balanceId: string; amount: Decimal; expiresAt: Date }[] = []
  for (const tranche of due) {
    const onChain = await loadBalance(tranche.balanceId!)
    if (!onChain) {
      // Gone from the ledger while the row says ACTIVE: only this link's key
      // (or wallet) could take it before expiry, outside Kleym. Skip it so the
      // rest can be claimed; recording it from the chain is reconciliation's
      // job (#162), and until then the link does not complete.
      logger.warn({ linkId: link.id, campaignId: link.campaignId, tranche: tranche.index }, 'tranche is ACTIVE but its balance is not on the ledger')
      continue
    }
    if (onChain.asset !== expectedAsset || !new Decimal(tranche.amount.toString()).equals(new Decimal(onChain.amount))) {
      logger.error(
        { linkId: link.id, campaignId: link.campaignId, tranche: tranche.index, expected: expectedAsset, onChain: onChain.asset, expectedAmount: tranche.amount.toString(), onChainAmount: onChain.amount },
        'ledger tranche does not match the link',
      )
      return conflict('This link does not match what is on the network. Contact the sender.')
    }
    if (link.recipientPublicKey &&
      !walletClaimantsMatch(onChain.claimants, link.recipientPublicKey, link.campaign.senderPublicKey, tranche.unlockAt, tranche.expiresAt)) {
      return conflict('The on-chain recipient rules do not match this link. Contact the sender.')
    }
    taken.push({ index: tranche.index, balanceId: tranche.balanceId!, amount: new Decimal(onChain.amount), expiresAt: tranche.expiresAt })
  }
  if (!taken.length) return conflict('The unlocked part of this prize has already been claimed.')

  return {
    kind: 'ok',
    value: {
      id: link.id,
      recipientPublicKey: link.recipientPublicKey,
      balanceId: taken[0]!.balanceId,
      balanceIds: taken.map((t) => t.balanceId),
      vesting: { round, tranches: taken.map((t) => t.index) },
      campaignId: link.campaignId,
      asset,
      // The LEDGER's amounts, summed: what TX2 must actually move.
      amount: taken.reduce((sum, t) => sum.plus(t.amount), new Decimal(0)).toFixed(7),
      expiresAt: new Date(Math.min(...taken.map((t) => t.expiresAt.getTime()))),
      sponsorPublicKey: sponsor.publicKey,
      receiveAs: [],
      exchangeDeposit: false,
      claimPolicy: link.campaign.claimPolicy,
    },
  }
}

/**
 * The ledger-attempt scope for one transaction of a claim. A vesting link is
 * claimed in rounds, each with its own TX1 and TX2, so each round gets its
 * own scope and an earlier round's settled record is never overwritten.
 */
function attemptScope(phase: 'materialise' | 'claim', link: { id: string; vesting: { round: number } | null }): string {
  return link.vesting ? `${phase}:${link.id}:r${link.vesting.round}` : `${phase}:${link.id}`
}

/**
 * Refuses to build anything if the sponsor cannot cover it.
 *
 * SPEC.md §12: sponsor exhaustion halts every claim in the system. Failing here
 * with a clear message beats letting Stellar reject the submission with
 * `tx_insufficient_balance`, which the recipient cannot act on and which leaves
 * a half-finished claim if it happens between TX1 and TX2.
 */
/**
 * The chokepoint every claim passes through, now per sponsor: the campaign's
 * bound sponsor is what is checked and what signs, so a pool failover for
 * new campaigns never touches a claim in flight (#48).
 */
async function guardSponsor(sponsorPublicKey: string): Promise<Outcome<Decimal>> {
  const spendable = await sponsorSpendable(sponsorPublicKey)

  if (spendable.lessThan(env.SPONSOR_MIN_BALANCE_ALERT)) {
    // Logged AND sent outward, deduplicated per sponsor for an hour. Not
    // awaited: the claim must not wait on the receiver (up to 5 s) — and
    // with Redis down that would be every claim, not once an hour.
    void alert('sponsor.low_balance', {
      sponsor: sponsorPublicKey,
      spendable: spendable.toFixed(),
      threshold: env.SPONSOR_MIN_BALANCE_ALERT,
    }, { dedupeKey: sponsorPublicKey }).then((delivered) => {
      // Outward to every organisation subscribed (#51), once per dedupe window.
      if (!delivered.deduplicated) {
        void emitWebhook(null, 'sponsor.low', { sponsorPublicKey, spendable: spendable.toFixed(), threshold: String(env.SPONSOR_MIN_BALANCE_ALERT) })
      }
    })
  }

  // Two accounts plus two trustlines at a 0.5 base reserve, with headroom.
  if (spendable.lessThan(5)) {
    return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }
  }

  return { kind: 'ok', value: spendable }
}

async function claimContext(
  link: LinkForClaim,
  ephemeralPublicKey: string,
  recipientPublicKey: string,
  conversion?: Conversion,
  memo?: DepositMemo,
): Promise<ClaimContext> {
  /*
   * A fresh `Account` rather than the Horizon response object. `AccountResponse`
   * is not an `Account` — it carries the sequence number but not the shape
   * TransactionBuilder wants, and the builder increments what it is given.
   */
  const sponsor = await horizon().loadAccount(link.sponsorPublicKey)
  return {
    sponsorAccount: new Account(sponsor.accountId(), sponsor.sequenceNumber()),
    sponsorPublicKey: link.sponsorPublicKey,
    walletBound: !!link.recipientPublicKey,
    ephemeralPublicKey,
    recipientPublicKey,
    asset: link.asset,
    amount: link.amount,
    balanceId: link.balanceId,
    balanceIds: link.balanceIds,
    networkPassphrase: env.NETWORK_PASSPHRASE,
    baseFee: env.BASE_FEE_STROOPS,
    ...(conversion ? { conversion } : {}),
    ...(memo ? { memo } : {}),
  }
}

/**
 * Receive-as (#74): the destination the recipient asked for, checked against
 * the SENDER's allow-list, and a fresh quote for it. Null destination means
 * "the campaign asset" and no quote. Thin books are the ordinary failure —
 * `no-path` is a conflict the page turns into "here is the original asset".
 */
async function resolveConversion(
  link: LinkForClaim,
  wanted: { assetCode: string; assetIssuer: string | null; destMin?: string } | undefined,
  quote: QuoteReader,
): Promise<Outcome<{ destAsset: Asset; quote: Quote } | null>> {
  if (link.recipientPublicKey && wanted) return conflict('Wallet-bound links receive the original asset in the assigned wallet.')
  if (!wanted) return { kind: 'ok', value: null }
  const destAsset = parseAssetRef(wanted.assetCode === 'XLM' ? 'XLM' : `${wanted.assetCode}:${wanted.assetIssuer ?? ''}`)
  if (!destAsset) return conflict('That is not an asset this link can be received as.')
  // The campaign asset itself is "no conversion", whatever the page sent.
  if (destAsset.equals(link.asset)) return { kind: 'ok', value: null }
  if (link.vesting) return conflict('A prize paid in parts arrives as the asset the sender sent.')
  if (!link.receiveAs.some((allowed) => allowed.equals(destAsset))) {
    return conflict('That is not an asset this link can be received as.')
  }
  const priced = await quote(link.asset, link.amount, destAsset)
  if (!priced) {
    return conflict(
      `There is no market right now to receive this as ${wanted.assetCode}. You can still receive ${link.asset.isNative() ? 'XLM' : link.asset.getCode()}.`,
      'no-path',
    )
  }
  /*
   * The floor the recipient READ is the floor they get. Between the quote on
   * the ready screen and the envelope there is a wallet connect, TX1 and a
   * ledger wait; if the book fell past the shown floor in that time, this
   * refuses rather than binding to a lower fresh figure and filling at it.
   */
  if (wanted.destMin) {
    const shown = new Decimal(wanted.destMin)
    if (new Decimal(priced.destAmount).lessThan(shown)) {
      return conflict(
        `The price moved: ${wanted.assetCode} would now deliver ${priced.destAmount}, below the ${shown.toFixed()} you were shown. Nothing was filled — pick again for a fresh price, or receive ${link.asset.isNative() ? 'XLM' : link.asset.getCode()}.`,
        'quote-missed',
      )
    }
    if (shown.greaterThan(priced.destMin)) priced.destMin = shown.toFixed(7)
  }
  return { kind: 'ok', value: { destAsset, quote: priced } }
}

export interface QuotePrepared {
  assetCode: string
  assetIssuer: string | null
  /** What the best path delivers now. */
  destAmount: string
  /** The bound TX2 will carry. Below it the claim refuses rather than fills. */
  destMin: string
}

/** A live quote for the page to show before the recipient commits. Same refusals as prepare. */
async function quoteReceiveAsUnobserved(
  ephemeralPublicKey: string,
  wanted: { assetCode: string; assetIssuer: string | null },
  quote: QuoteReader = quoteStrictSend,
): Promise<Outcome<QuotePrepared>> {
  const loaded = await loadClaimable(ephemeralPublicKey)
  // Anything not claimable — unknown, expired, claimed, suspended — is ONE
  // answer here. A typed conflict would tell a holder of the public key alone
  // which of those it is, which is what `resolve` refuses to say (§6.4).
  if (loaded.kind !== 'ok') return { kind: 'not-found' }
  const conversion = await resolveConversion(loaded.value, wanted, quote)
  if (conversion.kind !== 'ok') return conversion
  if (!conversion.value) return conflict('That is the asset this link already pays.')
  return {
    kind: 'ok',
    value: { ...assetFields(conversion.value.destAsset), destAmount: conversion.value.quote.destAmount, destMin: conversion.value.quote.destMin },
  }
}

export interface MaterialisePrepared {
  alreadyExists: boolean
  xdr: string | null
  operations: number
}

/**
 * TX1. Returns `{ alreadyExists: true }` and no XDR when the ephemeral account
 * is already on the ledger — the retry path SPEC.md §3.3.3 step 2 describes,
 * and the reason this is its own endpoint rather than a phase discriminator.
 */
async function prepareMaterialiseUnobserved(ephemeralPublicKey: string, typedRecipient?: string): Promise<Outcome<MaterialisePrepared>> {
  const loaded = await loadClaimable(ephemeralPublicKey)
  if (loaded.kind !== 'ok') return loaded

  // Typed address (#163): refused here, before TX1 exists, if it cannot be paid without a signature.
  if (typedRecipient) {
    const refused = await typedRecipientProblem(loaded.value, ephemeralPublicKey, typedRecipient)
    if (refused) return refused
  }

  const sponsor = await guardSponsor(loaded.value.sponsorPublicKey)
  if (sponsor.kind !== 'ok') return sponsor

  // Direct wallet claims have no temporary account and need no TX1.
  if (loaded.value.recipientPublicKey) return { kind: 'ok', value: { alreadyExists: true, xdr: null, operations: 0 } }
  if (await accountExists(ephemeralPublicKey)) {
    return { kind: 'ok', value: { alreadyExists: true, xdr: null, operations: 0 } }
  }

  const context = await claimContext(loaded.value, ephemeralPublicKey, ephemeralPublicKey)
  const built = buildMaterialise(context, { ephemeralTrusts: false })
  const attempt = await prepareAttempt(attemptScope('materialise', loaded.value), loaded.value.campaignId, 'MATERIALISE',
    signAsSponsor(built.xdr, env.NETWORK_PASSPHRASE, sponsorSecret(loaded.value.sponsorPublicKey)),
    { operations: built.operations, requiredSigners: [loaded.value.sponsorPublicKey, ephemeralPublicKey] })

  return {
    kind: 'ok',
    value: {
      alreadyExists: false,
      xdr: attempt.preparedXdr,
      operations: parseAttempt(attempt.preparedXdr).operations.length,
    },
  }
}

/**
 * Typed address (#163): the claim-policy rules, then one fresh ledger read of
 * the account and its trustline. A conflict when it cannot be paid; null when
 * it can.
 */
async function typedRecipientProblem(link: LinkForClaim, ephemeralPublicKey: string, address: string): Promise<Outcome<never> | null> {
  const input = { address, ephemeralPublicKey, assignedWallet: link.recipientPublicKey, policy: link.claimPolicy, assetCode: link.asset.isNative() ? 'XLM' : link.asset.getCode(), amount: link.amount }
  const early = typedAddressRefusal(input, null)
  if (early) return conflict(early, 'recipient-unready')
  const readiness = await recipientReadiness(address, link.asset, link.amount)
  const refused = typedAddressRefusal(input, readiness)
  if (refused) {
    logger.info({ linkId: link.id, campaignId: link.campaignId, ...readiness }, 'typed-address claim refused before anything was built')
    return conflict(refused, 'recipient-unready')
  }
  return null
}

export interface ClaimPrepared {
  xdr: string
  needsRecipientSignature: boolean
  operations: number
  /** Receive-as (#74): what TX2 delivers, when converting. Null: the campaign asset, as ever. */
  conversion: (QuotePrepared & { sendAmount: string }) | null
  /** Exchange deposit (#75): the memo TX2 carries, when claiming to an exchange. */
  memo: DepositMemo | null
  /** Vesting (D1): the tranches this transaction claims, by index. Null for a single-payout link. */
  tranches: number[] | null
}

/**
 * TX2. Requires the ephemeral account to exist — TX1 must have landed, in an
 * EARLIER ledger (§3.3.1). Refusing here is clearer than letting the network
 * answer `op_seq_num_too_far`, which reads like a Kleym bug.
 */
async function prepareClaimUnobserved(
  ephemeralPublicKey: string,
  recipientPublicKey: string,
  receiveAs?: { assetCode: string; assetIssuer: string | null; destMin?: string },
  memoInput?: { type: string; value: string },
  quote: QuoteReader = quoteStrictSend,
  typed = false,
): Promise<Outcome<ClaimPrepared>> {
  if (recipientPublicKey === ephemeralPublicKey) {
    return conflict('The destination cannot be the link’s own key.')
  }

  const loaded = await loadClaimable(ephemeralPublicKey)
  if (loaded.kind !== 'ok') return loaded

  /*
   * Typed address (#163): checked again, fresh, right before TX2 — the account
   * may have changed since TX1 — and the asset as sent only: a conversion or
   * an exchange memo is a different claim.
   */
  if (typed) {
    if (receiveAs || memoInput) return conflict('A typed address receives the asset as sent. Connect a wallet to receive another asset.', 'recipient-unready')
    const refused = await typedRecipientProblem(loaded.value, ephemeralPublicKey, recipientPublicKey)
    if (refused) return refused
  }

  if (loaded.value.recipientPublicKey) {
    if (recipientPublicKey !== loaded.value.recipientPublicKey) return conflict('Connect the wallet assigned to this link. A different wallet cannot claim it.')
    if (receiveAs || memoInput) return conflict('Wallet-bound links receive the original asset in the assigned wallet.')
    const sponsor = await guardSponsor(loaded.value.sponsorPublicKey)
    if (sponsor.kind !== 'ok') return sponsor
    const [exists, trusts] = await Promise.all([accountExists(recipientPublicKey), hasTrustline(recipientPublicKey, loaded.value.asset)])
    const context = await claimContext(loaded.value, ephemeralPublicKey, recipientPublicKey)
    const plan = buildClaim(context, { ephemeralExists: false, ephemeralTrusts: false, recipientExists: exists, recipientTrusts: exists && trusts })
    const attempt = await prepareAttempt(attemptScope('claim', loaded.value), loaded.value.campaignId, 'CLAIM',
      signAsSponsor(plan.xdr, env.NETWORK_PASSPHRASE, sponsorSecret(loaded.value.sponsorPublicKey)),
      { needsRecipientSignature: true, operations: plan.operations, conversion: null, memo: null,
        tranches: loaded.value.vesting?.tranches ?? null,
        requiredSigners: [loaded.value.sponsorPublicKey, recipientPublicKey] })
    return { kind: 'ok', value: { ...attempt.metadata as unknown as Omit<ClaimPrepared, 'xdr'>, xdr: attempt.preparedXdr } }
  }

  /*
   * Exchange deposit (#75). The memo is checked BEFORE anything is built or
   * signed — a deposit without one cannot be credited — and only where the
   * sender allowed the option.
   */
  let memo: DepositMemo | undefined
  if (memoInput) {
    if (loaded.value.vesting) return conflict('A prize paid in parts cannot be claimed to an exchange account. Connect a wallet instead.')
    if (!loaded.value.exchangeDeposit) {
      return conflict('This link cannot be claimed to an exchange account. Connect a wallet instead.')
    }
    const checked = checkMemo(memoInput)
    if (!checked.ok) return conflict(checked.detail, 'memo')
    memo = checked.memo
  }

  const sponsor = await guardSponsor(loaded.value.sponsorPublicKey)
  if (sponsor.kind !== 'ok') return sponsor

  if (!(await accountExists(ephemeralPublicKey))) {
    return conflict('Preparation is not finished yet. Complete the first step and wait one ledger.', 'not-ready')
  }

  /*
   * Quoted HERE, fresh, at the moment the envelope is built — not carried
   * over from what the page displayed. The envelope's own 180 s window is the
   * quote's lifetime: past it the network refuses the transaction outright.
   */
  const conversion = await resolveConversion(loaded.value, receiveAs, quote)
  if (conversion.kind !== 'ok') return conversion
  const converting = conversion.value
    ? { destAsset: conversion.value.destAsset, destMin: conversion.value.quote.destMin, path: conversion.value.quote.path }
    : undefined

  // The trustline that matters is for what the recipient RECEIVES (#74).
  const delivered = deliveredAsset({ asset: loaded.value.asset, conversion: converting })
  const [recipientLive, recipientTrusts, ephemeralTrusts] = await Promise.all([
    accountExists(recipientPublicKey),
    hasTrustline(recipientPublicKey, delivered),
    hasTrustline(ephemeralPublicKey, loaded.value.asset),
  ])

  /*
   * An exchange account cannot sign, and cannot be created or given a
   * trustline by this transaction. If it does not exist or does not accept
   * the asset, the deposit cannot arrive — refuse now, in words, rather than
   * after the recipient has committed.
   */
  if (memo && (!recipientLive || !recipientTrusts)) {
    const code = delivered.isNative() ? 'XLM' : delivered.getCode()
    return conflict(
      recipientLive
        ? `That address does not accept ${code}. Check the deposit address for ${code} with your exchange.`
        : 'That address does not exist on this network. Check the deposit address with your exchange.',
      'deposit-unready',
    )
  }

  const context = await claimContext(loaded.value, ephemeralPublicKey, recipientPublicKey, converting, memo)
  const ephemeralAccount = await horizon().loadAccount(ephemeralPublicKey)
  const createdLedger = Number(BigInt(ephemeralAccount.sequenceNumber()) >> 32n)
  const ledgers = await horizon().ledgers().order('desc').limit(1).call()
  const closedLedger = ledgers.records[0]?.sequence
  if (!closedLedger || closedLedger <= createdLedger) return conflict('Waiting for the next ledger before claiming.', 'not-ready')
  context.minimumClaimLedger = createdLedger + 1
  const plan = buildClaim(context, {
    ephemeralExists: true,
    ephemeralTrusts,
    recipientExists: recipientLive,
    recipientTrusts: recipientLive && recipientTrusts,
  })
  // Typed address (#163): nobody can sign for the recipient. The checks above make this unreachable; it stays a refusal, not an envelope.
  if (typed && plan.needsRecipientSignature) return conflict('That account would have to sign this claim, which a typed address cannot. Connect the wallet instead.', 'recipient-unready')

  const value = {
      xdr: signAsSponsor(plan.xdr, env.NETWORK_PASSPHRASE, sponsorSecret(loaded.value.sponsorPublicKey)),
      needsRecipientSignature: plan.needsRecipientSignature,
      operations: plan.operations,
      conversion: conversion.value
        ? {
            ...assetFields(conversion.value.destAsset),
            destAmount: conversion.value.quote.destAmount,
            destMin: conversion.value.quote.destMin,
            sendAmount: loaded.value.amount,
          }
        : null,
      memo: memo ?? null,
      tranches: loaded.value.vesting?.tranches ?? null,
  }
  const scope = attemptScope('claim', loaded.value)
  const prior = await prisma.ledgerAttempt.findUnique({ where: { scope } })
  if (prior?.status === 'PREPARED') {
    const old = prior.metadata as unknown as Omit<ClaimPrepared, 'xdr'>
    if (recipientOf(parseAttempt(prior.preparedXdr)) !== recipientPublicKey || old.needsRecipientSignature !== value.needsRecipientSignature ||
      JSON.stringify(old.memo) !== JSON.stringify(value.memo) || JSON.stringify(old.conversion) !== JSON.stringify(value.conversion)) {
      await prisma.ledgerAttempt.updateMany({ where: { scope, transactionHash: prior.transactionHash, status: 'PREPARED' }, data: { status: 'FAILED' } })
    }
  }
  const attempt = await prepareAttempt(scope, loaded.value.campaignId, 'CLAIM', value.xdr,
    JSON.parse(JSON.stringify({ ...value, xdr: undefined,
      requiredSigners: [loaded.value.sponsorPublicKey, ephemeralPublicKey, ...(plan.needsRecipientSignature ? [recipientPublicKey] : [])] })))
  if (recipientOf(parseAttempt(attempt.preparedXdr)) !== recipientPublicKey) {
    return conflict('An existing claim attempt is bound to another recipient. Complete that attempt before changing wallets.')
  }
  return { kind: 'ok', value: { ...attempt.metadata as unknown as Omit<ClaimPrepared, 'xdr'>, xdr: attempt.preparedXdr } }
}

export interface Submitted {
  hash: string
  phase: 'materialise' | 'claim'
  /** True when this submission returned an already-recorded result. */
  replay: boolean
}

/**
 * Submits a signed envelope and records what the LEDGER did.
 *
 * A link becomes CLAIMED here and nowhere else, and only from a transaction
 * Horizon accepted into a closed ledger — never from a client saying so
 * (AGENT.md §4.2).
 *
 * Idempotency is keyed on the transaction HASH rather than an
 * `Idempotency-Key` header. The claim endpoints are unauthenticated, so there
 * is no user to scope a key to; the hash is intrinsic to the envelope, so a
 * double-click submits the same bytes and lands on the same row. Stellar
 * itself also rejects a replayed sequence number, but that arrives as an error
 * the recipient would see — this returns the original result instead.
 */
export type Submitter = (transaction: Transaction) => Promise<{ hash: string; successful: boolean; ledger?: number; feeCharged?: string | number | null; resultXdr?: string; errorCode?: string; settledAt?: string }>

/** The real one. Injectable for the same reason `loadClaimable`'s read is. */
const submitToHorizon: Submitter = async (transaction) => {
  const response = await horizon().submitTransaction(transaction)
  if (response.successful !== true || !Number.isInteger(response.ledger)) throw new Error('Ledger inclusion is not confirmed')
  return { hash: response.hash, successful: true, ledger: response.ledger, feeCharged: feeChargedOf(response.result_xdr), resultXdr: response.result_xdr }
}

const submitLinkSelect = {
  id: true, recipientPublicKey: true, amount: true, status: true, campaignId: true, claimTxHash: true, claimedBy: true, balanceId: true, suspendedAt: true, deliveredAmount: true, claimedUnder: true,
  tranches: { select: { index: true, balanceId: true, status: true, claimTxHash: true, claimedAt: true, expiresAt: true } },
  campaign: { select: { network: true, sponsorPublicKey: true, suspendedAt: true, expiresAt: true, assetCode: true, assetIssuer: true, claimPolicy: true, organizationId: true } },
} satisfies Prisma.ClaimLinkSelect
type SubmitLink = Prisma.ClaimLinkGetPayload<{ select: typeof submitLinkSelect }>

/** What the ledger did, from this submit's result or the attempt row that recorded it. */
type Landed = { hash: string; resultXdr?: string; settledAt?: string; feeCharged?: string | number | null }

async function submitClaimUnobserved(
  ephemeralPublicKey: string,
  signedXdr: string,
  phase: 'materialise' | 'claim',
  submit: Submitter = submitToHorizon,
  lookup: AttemptLookup = submit === submitToHorizon ? lookupAttempt : async () => null,
): Promise<Outcome<Submitted>> {
  const link = await prisma.claimLink.findUnique({ where: { ephemeralPublicKey }, select: submitLinkSelect })
  if (!link) return { kind: 'not-found' }

  if ((link.campaign.claimPolicy === 'WALLET') !== !!link.recipientPublicKey) {
    return { kind: 'unavailable', detail: 'This link has inconsistent recipient terms. Contact the sender.' }
  }
  const networkProblem = campaignContextProblem(link.campaign)
  if (networkProblem) return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }

  /*
   * Suspended (#72): Kleym has stopped participating, and that has to hold
   * HERE too — a sponsor-signed envelope prepared seconds before suspension
   * is still valid for its signing window, and submitting it would record a
   * Kleym claim after `suspendedAt`. Same 404 as prepare, for the §6.4 reason;
   * a recorded replay of an earlier successful submit still answers as such.
   */
  let transaction: Transaction
  try {
    const parsed = TransactionBuilder.fromXDR(signedXdr, env.NETWORK_PASSPHRASE)
    if (!(parsed instanceof Transaction)) return conflict('Unexpected transaction envelope.')
    transaction = parsed
  } catch {
    return conflict('That transaction could not be read.')
  }

  /*
   * The envelope must be one Kleym built. It arrives from an unauthenticated
   * caller, so without this check anyone could hand us an arbitrary signed
   * transaction and have Kleym submit it and record a claim against a link.
   */
  // THIS campaign's sponsor, not any sponsor in the pool: an envelope built
  // for one sponsor is not a Kleym envelope for a campaign bound to another.
  const boundSponsor = sponsorFor(link.campaign.sponsorPublicKey)
  if (!boundSponsor) {
    logger.error({ linkId: link.id, campaignId: link.campaignId, sponsor: link.campaign.sponsorPublicKey }, 'campaign is bound to a sponsor that is no longer in the pool; see docs/sponsor-runbook.md')
    return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }
  }
  if (transaction.source !== boundSponsor.publicKey) {
    return conflict('That transaction was not prepared by Kleym.')
  }

  /*
   * And it must be THIS link's envelope.
   *
   * Sponsor-source alone is not enough. `ephemeralPublicKey` and `signedXdr`
   * arrive as two independent inputs, so without binding them a valid envelope
   * prepared for link A — which A's own holder obtains legitimately, it is
   * their claim — can be posted under link B's public key. The submit
   * succeeds, and B's row is written CLAIMED with A's transaction hash and the
   * attacker's address, while B's balance sits untouched on the ledger with no
   * path out until expiry.
   *
   * That would make knowing a PUBLIC KEY sufficient to destroy a link, and the
   * design rests on the opposite: the seed is the bearer instrument, the public
   * key is not. It is why `resolve` takes `pk` over the wire at all.
   *
   * Reproduced before this check existed; scripts/verify-claims.ts §4 keeps it
   * reproduced.
   */
  /*
   * Vesting (D1): the envelope may claim any of the link's funded, unclaimed
   * tranches — prepare decided which were unlocked, the ledger enforces it.
   */
  const vesting = link.tranches.length > 0
  const claimable = vesting
    ? link.tranches.filter((t) => t.status === 'ACTIVE' && t.balanceId).map((t) => t.balanceId!)
    : link.balanceId ? [link.balanceId] : []
  const hash = transaction.hash().toString('hex')
  // A round already recorded: answer it as the replay it is, before the scope moves on.
  if (vesting && link.tranches.some((t) => t.claimTxHash === hash)) {
    /*
     * The link's LAST round, recorded but not completed: reconciliation
     * recorded it from the ledger, or another submit recorded it and has not
     * settled its attempt yet. Whoever settles the round's attempt completes
     * the link, here as further down, so a retry or the attempt-recovery
     * worker still sends its audit row, webhook and receipt email, once.
     */
    if (phase === 'claim') {
      const recorded = await prisma.ledgerAttempt.findUnique({ where: { transactionHash: hash } })
      if (recorded && recorded.campaignId === link.campaignId && recorded.kind === 'CLAIM') {
        // Any recorded round's attempt left SUBMITTED is confirmed first, final or not: an open
        // attempt holds the sponsor source back for every other transaction.
        const confirmed = await confirmRecordedAttempt(link, transaction, recorded, submit, lookup)
        if ('outcome' in confirmed) return confirmed.outcome
        const round = confirmed.attempt
        if (link.status === 'CLAIMED' && link.claimTxHash === hash && link.deliveredAmount && roundWasFinal(link, hash, round.ledgerSettledAt)) {
          const finished = await finishRecordedClaim(link, transaction, round, ephemeralPublicKey, link.deliveredAmount.toFixed(), submit, lookup)
          if (finished) return finished
        }
      }
    }
    /*
     * Every part is recorded but the link is not settled yet: reconciliation
     * is between recording the parts and settling the link, or a submit is
     * between its record and its gate. Leave the attempt CONFIRMED, so the
     * submit's gate, or a later retry here, still completes the link.
     */
    if (phase === 'claim' && link.status !== 'CLAIMED' && link.tranches.every((t) => t.status !== 'ACTIVE')) {
      return { kind: 'ok', value: { hash, phase, replay: true } }
    }
    /*
     * An earlier round recorded by reconciliation, or by a submit that stopped
     * before settling its attempt: settling it here owns the round's audit row
     * and count, as below. The final round was completed above instead.
     */
    const owned = await prisma.ledgerAttempt.updateMany({ where: { campaignId: link.campaignId, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
    if (owned.count === 1 && phase === 'claim') {
      const now = Date.now()
      await noteTrancheRound(link, transaction, hash, ephemeralPublicKey, {
        claimed: link.tranches.filter((t) => t.claimTxHash === hash).map((t) => t.index).sort((a, b) => a - b),
        remaining: link.tranches.filter((t) => t.status === 'ACTIVE' && t.expiresAt.getTime() > now).length,
      })
    }
    return { kind: 'ok', value: { hash, phase, replay: true } }
  }

  const binding = envelopeBinding(transaction, phase, claimable, ephemeralPublicKey, link.recipientPublicKey)
  if (!binding.ok) return conflict(binding.detail)

  const round = vesting ? { round: link.tranches.filter((t) => t.status === 'CLAIMED').length } : null
  const attempt = await prisma.ledgerAttempt.findUnique({ where: { scope: attemptScope(phase, { id: link.id, vesting: round }) } })
  if (!attempt || attempt.transactionHash !== hash) return conflict('That transaction was not the prepared envelope for this link.')
  const required = (attempt.metadata as { requiredSigners: string[] }).requiredSigners
  if (!required.every((key) => hasSignature(transaction, key))) return conflict('A required transaction signature is missing or invalid.')
  if (attempt.status === 'FAILED') return conflict('The transaction failed. Prepare a new claim and try again.')
  const stopped = !!(link.suspendedAt || link.campaign.suspendedAt)
  const expired = link.campaign.expiresAt.getTime() <= Date.now()
  if (attempt.status === 'PREPARED') {
    if (stopped) return { kind: 'not-found' }
    if (expired) return conflict('This link has expired. The funds return to the sender.', 'expired')
  }

  // Already recorded: return what happened rather than submitting again.
  if (link.claimTxHash === hash) {
    /*
     * A single payout reconciliation recorded from the ledger (it writes the
     * hash, never `claimedUnder`) while this attempt was still open: the
     * submit that owned it stopped before completing. Complete it here, once,
     * so a retry or the attempt-recovery worker still sends its side effects.
     */
    if (phase === 'claim' && !vesting && link.claimedUnder === null && attempt.status !== 'SETTLED') {
      const finished = await finishRecordedClaim(link, transaction, attempt, ephemeralPublicKey, null, submit, lookup)
      if (finished) return finished
    }
    await prisma.ledgerAttempt.updateMany({ where: { scope: attempt.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
    return { kind: 'ok', value: { hash, phase, replay: true } }
  }
  if (phase === 'claim' && link.status === 'CLAIMED') {
    return conflict('This link has already been claimed.', 'already-claimed')
  }

  /*
   * TX1 REPLAY. §3.3 requires a ledger boundary before TX2 and clients re-poll
   * across it — which is why `materialise` carries the looser 20/min limit — so
   * a double-submit of TX1 is the ordinary case, not an edge one.
   *
   * `claimTxHash` records only TX2, so the hash short-circuit above cannot
   * catch this and the submit would reach Stellar and come back `tx_bad_seq`:
   * a 409 carrying a raw protocol code at the least recoverable moment in the
   * flow. The ledger already answers the question honestly — if the ephemeral
   * account exists, TX1 landed.
   */
  const providerProblem = await stellarContextProblem(link.campaign)
  if (providerProblem) return { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' }

  let result: Awaited<ReturnType<Submitter>>
  try {
    result = await executeAttempt(attempt, transaction, submit, lookup, !stopped && !expired)
  } catch (error) {
    if (error instanceof SourceCoordinationError) return { kind: 'unavailable', detail: error.message }
    const code = horizonResultCode(error)

    /*
     * `tx_bad_seq` on a replay means these exact bytes already landed —
     * Stellar refusing a spent sequence number. Treat it as the replay it is.
     */
    if (code === 'tx_bad_seq' && link.claimTxHash) {
      return { kind: 'ok', value: { hash: link.claimTxHash, phase, replay: true } }
    }

    /*
     * Receive-as (#74): the book moved past `destMin` between quote and
     * ledger. The whole transaction failed, so the balance is still
     * claimable — this is the bound doing its job, not an error to hide.
     * The page offers the original asset.
     */
    if (phase === 'claim' && QUOTE_MISSED_CODES.has(code)) {
      logger.warn({ linkId: link.id, code }, 'receive-as quote could not be met; claim refused rather than filled')
      return conflict('The price moved before the claim landed, so it was not filled. Your funds are safe — you can receive the original asset instead.', 'quote-missed')
    }

    logger.error({ linkId: link.id, phase, code }, 'claim submission rejected')
    return { kind: 'unavailable', detail: 'The transaction is awaiting confirmation. Try again to check the same transaction.' }
  }

  if (!result.successful) {
    if (phase === 'claim' && result.errorCode && QUOTE_MISSED_CODES.has(result.errorCode)) {
      return conflict('The price moved before the claim landed, so it was not filled. Your funds are safe — you can receive the original asset instead.', 'quote-missed')
    }
    logger.error({ linkId: link.id, phase, hash: result.hash }, 'claim transaction was refused or failed')
    return conflict('The transaction did not succeed on the network.')
  }

  /*
   * Only TX2 completes a claim. TX1 materialises the ephemeral account and
   * moves nothing — recording CLAIMED there would mark a link claimed while
   * the funds are still in the claimable balance.
   */
  let vestingDelivered: string | null = null
  if (phase === 'claim' && vesting) {
    const recorded = await recordTrancheClaim(link, transaction, result.hash, ledgerSettlementTime(result.settledAt))
    vestingDelivered = recorded.delivered
    if (vestingDelivered === null) {
      // A round that leaves parts for later is still a successful claim; the last round is counted below.
      // Whoever settles the round's attempt owns its audit row and count, once, even when reconciliation recorded the parts (#189).
      const owned = await prisma.ledgerAttempt.updateMany({ where: { scope: attempt.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
      if (owned.count === 1) await noteTrancheRound(link, transaction, result.hash, ephemeralPublicKey, recorded)
      return { kind: 'ok', value: { hash: result.hash, phase, replay: owned.count === 0 } }
    }
    /*
     * The last round completes the link, once. The gate is this round's own
     * attempt moving CONFIRMED -> SETTLED, which only a submit writes: not
     * whoever recorded the parts, because reconciliation may have recorded
     * them from the ledger while this submit was in flight, and the link
     * still needs its audit row, webhook and receipt email (#182 F2). Of two
     * submits at once, only the one that settles the attempt continues.
     */
    const owned = await prisma.ledgerAttempt.updateMany({ where: { scope: attempt.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
    if (owned.count === 0) return { kind: 'ok', value: { hash: result.hash, phase, replay: true } }
  }

  if (phase === 'claim' && !(await completeClaim(link, transaction, result, ephemeralPublicKey, vestingDelivered, attempt.scope))) {
    return { kind: 'ok', value: { hash: result.hash, phase, replay: true } }
  }

  await prisma.ledgerAttempt.updateMany({ where: { scope: attempt.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
  return { kind: 'ok', value: { hash: result.hash, phase, replay: attempt.status === 'SETTLED' } }
}

/**
 * Whether the link's recorded round `hash` was its final round: no part left
 * unclaimed was still open when that round reached the ledger. A link that a
 * reclaim or lapse finished after a non-final round is not completed from
 * that round. The round's time is its parts' ledger time, else its attempt's;
 * with neither known, it is final only if every part is claimed.
 */
function roundWasFinal(link: SubmitLink, hash: string, attemptTime: Date | null): boolean {
  const times = link.tranches.filter((t) => t.claimTxHash === hash && t.claimedAt).map((t) => t.claimedAt!.getTime())
  const at = times.length > 0 ? Math.max(...times) : attemptTime?.getTime()
  if (at === undefined) return link.tranches.every((t) => t.status === 'CLAIMED')
  return link.tranches.every((t) => t.status === 'CLAIMED' || t.expiresAt.getTime() <= at)
}

/**
 * A recorded claim's attempt, confirmed: one still SUBMITTED is confirmed by
 * looking up its exact hash, never resubmitted, and returned as it now
 * stands. An outcome when it cannot be confirmed yet.
 */
async function confirmRecordedAttempt(
  link: SubmitLink, transaction: Transaction, round: LedgerAttempt, submit: Submitter, lookup: AttemptLookup,
): Promise<{ attempt: LedgerAttempt } | { outcome: Outcome<Submitted> }> {
  if (round.status !== 'SUBMITTED') return { attempt: round }
  if (await stellarContextProblem(link.campaign)) return { outcome: { kind: 'unavailable', detail: 'Claims are temporarily unavailable. Try again shortly.' } }
  try {
    await executeAttempt(round, transaction, submit, lookup, false)
  } catch (error) {
    logger.warn({ linkId: link.id, hash: round.transactionHash, reason: error instanceof Error ? error.message : 'unknown' }, 'recorded claim could not be confirmed yet')
    return { outcome: { kind: 'unavailable', detail: 'The transaction is awaiting confirmation. Try again to check the same transaction.' } }
  }
  return { attempt: (await prisma.ledgerAttempt.findUnique({ where: { scope: round.scope } })) ?? round }
}

/**
 * Completes a claim that is already recorded on the link (by reconciliation,
 * or by a submit that stopped before completing), from a retry or the
 * attempt-recovery worker. A SUBMITTED attempt is confirmed by looking up
 * its exact hash, never resubmitted. Null when there is nothing to complete
 * here, so the caller answers the replay.
 */
async function finishRecordedClaim(
  link: SubmitLink, transaction: Transaction, round: LedgerAttempt, ephemeralPublicKey: string,
  vestingDelivered: string | null, submit: Submitter, lookup: AttemptLookup,
): Promise<Outcome<Submitted> | null> {
  const hash = round.transactionHash
  const confirmed = await confirmRecordedAttempt(link, transaction, round, submit, lookup)
  if ('outcome' in confirmed) return confirmed.outcome
  if (confirmed.attempt.transactionHash !== hash || confirmed.attempt.status !== 'CONFIRMED') return null
  round = confirmed.attempt
  const landed = { hash, resultXdr: round.resultXdr ?? undefined, settledAt: round.ledgerSettledAt?.toISOString(), feeCharged: round.feeCharged }
  if (vestingDelivered !== null) {
    // The gate for a vesting link: this round's attempt moving CONFIRMED -> SETTLED, once.
    const owned = await prisma.ledgerAttempt.updateMany({ where: { scope: round.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
    if (owned.count !== 1) return null
    await completeClaim(link, transaction, landed, ephemeralPublicKey, vestingDelivered, round.scope)
    return { kind: 'ok', value: { hash, phase: 'claim', replay: false } }
  }
  // A single payout is gated on its claim record (`claimedUnder`) inside completeClaim.
  if (!(await completeClaim(link, transaction, landed, ephemeralPublicKey, null, round.scope))) return null
  await prisma.ledgerAttempt.updateMany({ where: { scope: round.scope, transactionHash: hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
  return { kind: 'ok', value: { hash, phase: 'claim', replay: false } }
}

/**
 * Completes a claim that landed: records it on the link and runs its side
 * effects once (audit row, valuation, receipt and its email, analytics count,
 * webhook). False when another submit already completed it. A vesting link's
 * last round arrives here only after its caller settled the round's attempt,
 * which is the gate; a single payout is gated on its claim record below.
 */
async function completeClaim(link: SubmitLink, transaction: Transaction, landed: Landed, ephemeralPublicKey: string, vestingDelivered: string | null, scope: string): Promise<boolean> {
  const vesting = link.tranches.length > 0
  const recipient = recipientOf(transaction)
  const memo = memoOf(transaction.memo)
  // A wallet claim delivers the campaign asset, the link amount; the last round of a vesting link (D1), what every round delivered.
  const delivered = link.recipientPublicKey || vesting
    ? { asset: link.campaign.assetCode === 'XLM' ? 'XLM' : `${link.campaign.assetCode}:${link.campaign.assetIssuer}`, amount: vestingDelivered ?? link.amount.toString() }
    : deliveredOf(transaction, landed.resultXdr)
  const claimedAt = ledgerSettlementTime(landed.settledAt)
  const observedAt = new Date()
  const claimData = {
    status: 'CLAIMED',
    // Ledger time or nothing, and never erase one reconciliation already recorded.
    ...(claimedAt ? { claimedAt, ledgerSettledAt: claimedAt } : {}),
    observedAt,
    claimTxHash: landed.hash,
    claimedBy: recipient,
    // Beside the recipient, off the same envelope (#75).
    claimMemoType: memo?.type ?? null,
    claimMemo: memo?.value ?? null,
    // What the recipient received (#81): the destination asset and the delivered amount, off the same envelope.
    deliveredAsset: delivered?.asset ?? null,
    deliveredAmount: delivered?.amount ?? null,
    // The policy the gate held this claim to (#79), beside the claim itself.
    claimedUnder: link.campaign.claimPolicy,
  } satisfies Prisma.ClaimLinkUpdateManyMutationInput
  const claimSelect = {
    campaign: { select: { organizationId: true, emailReceipts: true, user: { select: { username: true } } } },
    delivery: { select: { id: true, email: true } },
    ledgerSettledAt: true,
  } satisfies Prisma.ClaimLinkSelect
  /*
   * Single payout: recording the claim gates the side effects below, so a
   * concurrent double-submit of the same TX2 records, audits, notifies and
   * queues the receipt once. The gate is `claimedUnder`, which only this
   * path writes for a single-payout link: reconciliation may already have
   * moved the link to CLAIMED from the ledger, and this submit still
   * completes it. A vesting link's last round is gated by settling its attempt first.
   */
  if (!vesting) {
    const transition = await prisma.claimLink.updateMany({
      where: { id: link.id, status: { in: ['ACTIVE', 'EXPIRED', 'CLAIMED'] }, claimedUnder: null },
      data: claimData,
    })
    if (transition.count === 0) {
      const current = await prisma.claimLink.findUnique({ where: { id: link.id }, select: { status: true } })
      if (current?.status !== 'CLAIMED') logger.error({ linkId: link.id, status: current?.status, hash: landed.hash }, 'a successful claim landed on a link that is not claimable; left for reconciliation')
      await prisma.ledgerAttempt.updateMany({ where: { scope: scope, transactionHash: landed.hash, status: 'CONFIRMED' }, data: { status: 'SETTLED' } })
      return false
    }
  }
  const claimed = vesting
    ? await prisma.claimLink.update({ where: { id: link.id }, data: claimData, select: claimSelect })
    : await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id }, select: claimSelect })
  logger.info({ linkId: link.id, campaignId: link.campaignId, hash: landed.hash, policy: policyFromRow(link.campaign.claimPolicy) }, 'link claimed')
  // What this claim was worth at THIS ledger time (#80), captured once. Never fails the claim.
  await recordClaimValuation(link.id, landed.feeCharged ?? null).catch((error: unknown) =>
    logger.error({ linkId: link.id, reason: error instanceof Error ? error.message : 'unknown' }, 'claim valuation could not be recorded'),
  )
  /*
   * The signed receipt (#81), issued now — while the inputs are exactly what
   * the ledger just did — and never regenerated. A failure here must not
   * fail the claim, which has already happened: it is logged and the
   * receipt is issued on the next fetch instead.
   */
  const receipt = await issueReceipt(link.id).catch((error: unknown) => {
    logger.error({ linkId: link.id, reason: error instanceof Error ? error.message : 'unknown' }, 'receipt could not be issued at claim time')
    return null
  })
  if (receipt && claimed.campaign.emailReceipts && claimed.delivery?.email && recipient) {
    // The recipient's copy, only where an address exists. Nothing from the link in it.
    await enqueueReceipt({
      kind: 'receipt', deliveryId: claimed.delivery.id, linkId: link.id, email: claimed.delivery.email,
      senderName: claimed.campaign.user.username, amount: receipt.contents.claim.amount, assetCode: receipt.contents.claim.assetCode,
      recipient, claimedAt: receipt.contents.claim.claimedAt, transactionHash: landed.hash,
      receiptId: receipt.receiptId, canonical: receipt.canonical, signature: receipt.signature, publicKey: receipt.publicKey,
    }).catch((error: unknown) => logger.error({ linkId: link.id, reason: error instanceof Error ? error.message : 'unknown' }, 'receipt email could not be queued'))
  }
  // The audit trail names the policy (#79). No user: the recipient is anonymous by design.
  await recordAudit({
    userId: null,
    organizationId: link.campaign.organizationId,
    action: 'link.claim',
    entityType: 'link',
    entityId: link.id,
    metadata: { campaignId: link.campaignId, policy: policyFromRow(link.campaign.claimPolicy), claimTxHash: landed.hash, claimedBy: recipient ?? '' },
    ip: null,
  })
  trackClaim('claim_succeeded', ephemeralPublicKey)
  // The ephemeral PUBLIC key and the claimant — what the ledger shows. Never the link (#51).
  await emitWebhook(claimed.campaign.organizationId, 'link.claimed', {
    campaignId: link.campaignId, linkId: link.id, ephemeralPublicKey, claimedBy: recipient ?? '', claimTxHash: landed.hash,
    // The row's ledger time: this claim's, or the one reconciliation recorded.
    claimedAt: claimed.ledgerSettledAt?.toISOString() ?? null, observedAt: observedAt.toISOString(), timeSource: claimed.ledgerSettledAt ? 'ledger' : 'unavailable',
    claimMemoType: memo?.type ?? null, claimMemo: memo?.value ?? null,
    receiptId: receipt?.receiptId ?? null,
  })
  return true
}

/**
 * Is this envelope the one prepared for THIS link?
 *
 * TX2 is bound by the balance it claims: `claimClaimableBalance` must name this
 * link's `balanceId`, and the operations that spend must be sourced from this
 * link's ephemeral account. TX1 is bound by what it creates: `createAccount`
 * must name this ephemeral key.
 *
 * Both are checked against the ROW, not against anything else the caller sent —
 * the caller supplies the key and the envelope independently, and it is exactly
 * that independence the check closes.
 */
function envelopeBinding(
  transaction: Transaction,
  phase: 'materialise' | 'claim',
  balanceIds: string[],
  ephemeralPublicKey: string,
  recipientPublicKey?: string | null,
): { ok: true } | { ok: false; detail: string } {
  const wrong = { ok: false as const, detail: 'That transaction is not for this link.' }
  const claims = transaction.operations.filter((op) => op.type === 'claimClaimableBalance')
  // Every balance claimed is one of THIS link's, each at most once.
  const ownBalances = claims.length > 0 && claims.every((op) => balanceIds.includes(op.balanceId)) &&
    new Set(claims.map((op) => op.balanceId)).size === claims.length

  if (recipientPublicKey) {
    return phase === 'claim' && ownBalances && claims.every((op) => op.source === recipientPublicKey) &&
      !transaction.operations.some((op) => op.type === 'payment' || op.type === 'pathPaymentStrictSend' || op.type === 'accountMerge')
      ? { ok: true } : wrong
  }
  if (phase === 'materialise') {
    const creates = transaction.operations.some(
      (op) => op.type === 'createAccount' && op.destination === ephemeralPublicKey,
    )
    return creates ? { ok: true } : wrong
  }

  if (!ownBalances) return wrong

  /*
   * The merge is what disposes of the ephemeral account, and the payment is
   * what moves the funds. Both must be sourced from THIS link's key, or the
   * envelope claims the right balance while spending someone else's account.
   */
  const spendsElsewhere = transaction.operations.some(
    (op) =>
      (op.type === 'accountMerge' || op.type === 'payment' || op.type === 'pathPaymentStrictSend') &&
      op.source !== undefined &&
      op.source !== ephemeralPublicKey,
  )
  return spendsElsewhere ? wrong : { ok: true }
}

/**
 * Vesting (D1): records one claim round on the tranches whose balances the
 * envelope claimed — from the confirmed transaction, never the request.
 *
 * The round is final when no tranche can still reach the recipient: every
 * other tranche is claimed or past its own expiry (returning to the sender
 * is the reclaim's business). The final round marks the link CLAIMED in the
 * SAME database transaction as its tranches, so a stop between the two can
 * never leave every tranche claimed under a link that is still ACTIVE.
 * Returns the amount delivered across all rounds when final (null otherwise),
 * the parts this round claimed, and how many are still open.
 */
async function recordTrancheClaim(
  link: { id: string; campaignId: string; campaign: { organizationId: string | null; claimPolicy: ClaimPolicyRow; assetCode: string; assetIssuer: string | null } },
  transaction: Transaction,
  hash: string,
  claimedAt: Date | null,
): Promise<{ delivered: string | null; claimed: number[]; remaining: number }> {
  const balanceIds = transaction.operations.flatMap((op) => (op.type === 'claimClaimableBalance' ? [op.balanceId] : []))
  const recipient = recipientOf(transaction)
  const { claimed, remaining, delivered, fresh } = await prisma.$transaction(async (tx) => {
    const updated = await tx.claimTranche.updateMany({
      where: { linkId: link.id, balanceId: { in: balanceIds }, status: 'ACTIVE' },
      // Ledger time or nothing — never application time, as on the link.
      data: { status: 'CLAIMED', claimTxHash: hash, claimedAt },
    })
    const rows = await tx.claimTranche.findMany({ where: { linkId: link.id }, select: { index: true, status: true, claimTxHash: true, amount: true, unlockAt: true, expiresAt: true } })
    const now = new Date()
    const open = rows.filter((t) => { const state = trancheState(t, now); return state === 'locked' || state === 'unlocked' })
    const total = rows.filter((t) => t.status === 'CLAIMED').reduce((sum, t) => sum.plus(t.amount.toString()), new Decimal(0)).toFixed()
    if (open.length === 0) {
      await tx.claimLink.updateMany({
        // EXPIRED too: the expiry sweep may have run between the ledger and this record.
        where: { id: link.id, status: { in: ['ACTIVE', 'EXPIRED'] } },
        data: {
          status: 'CLAIMED', claimedAt, ledgerSettledAt: claimedAt, observedAt: now, claimTxHash: hash, claimedBy: recipient,
          deliveredAsset: link.campaign.assetCode === 'XLM' ? 'XLM' : `${link.campaign.assetCode}:${link.campaign.assetIssuer}`,
          deliveredAmount: total, claimedUnder: link.campaign.claimPolicy,
        },
      })
    }
    return { claimed: rows.filter((t) => t.claimTxHash === hash).map((t) => t.index).sort((a, b) => a - b), remaining: open.length, delivered: total, fresh: updated.count > 0 }
  })
  if (fresh) logger.info({ linkId: link.id, campaignId: link.campaignId, hash, tranches: claimed, remaining }, 'vesting tranches claimed')
  return { delivered: remaining === 0 ? delivered : null, claimed, remaining }
}

/**
 * The audit row and count of a round that left parts for later. The caller has
 * just moved the round's attempt CONFIRMED -> SETTLED, which happens once, so
 * these are written once whoever recorded the parts.
 */
async function noteTrancheRound(link: SubmitLink, transaction: Transaction, hash: string, ephemeralPublicKey: string, round: { claimed: number[]; remaining: number }): Promise<void> {
  await recordAudit({
    userId: null,
    organizationId: link.campaign.organizationId,
    action: 'link.tranche_claim',
    entityType: 'link',
    entityId: link.id,
    metadata: { campaignId: link.campaignId, tranches: round.claimed.join(','), remaining: round.remaining, claimTxHash: hash, claimedBy: recipientOf(transaction) ?? '' },
    ip: null,
  })
  trackClaim('claim_succeeded', ephemeralPublicKey)
}

/**
 * Who received the funds, read from the transaction rather than the request.
 *
 * The PAYMENT's destination — `payment`, or `pathPaymentStrictSend` when
 * receiving as another asset (#74). It used to be the merge destination, which
 * was the recipient by construction; with an exchange deposit (#75) the merge
 * goes to the sponsor instead, and reading it would record the sponsor as
 * every exchange recipient. The merge is the fallback only for an envelope
 * with no payment at all, which Kleym does not build. Taking it from the
 * envelope means the recorded `claimedBy` matches what the ledger did, not
 * what a client claimed alongside it.
 */
export function recipientOf(transaction: Transaction): string | null {
  for (const operation of transaction.operations) {
    if (operation.type === 'payment' || operation.type === 'pathPaymentStrictSend') return operation.destination
  }
  for (const operation of transaction.operations) {
    if (operation.type === 'accountMerge') return operation.destination
  }
  for (const operation of transaction.operations) {
    if (operation.type === 'claimClaimableBalance') return operation.source ?? transaction.source
  }
  return null
}

/**
 * What TX2 delivered (#81): the asset and amount the recipient received.
 * A plain payment says both on the envelope. A receive-as claim (#74) is a
 * `pathPaymentStrictSend`: the envelope names the destination asset and only
 * a floor for the amount — the amount actually delivered is in the RESULT,
 * so it is read from there and left null when the result is not on hand
 * rather than attested from the floor.
 */
export function deliveredOf(transaction: Transaction, resultXdr: string | undefined): { asset: string; amount: string | null } | null {
  const ref = (asset: Asset) => (asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`)
  for (const [index, operation] of transaction.operations.entries()) {
    if (operation.type === 'payment') return { asset: ref(operation.asset), amount: new Decimal(operation.amount).toFixed() }
    if (operation.type === 'pathPaymentStrictSend') {
      let amount: string | null = null
      if (resultXdr) {
        try {
          const results = xdr.TransactionResult.fromXDR(resultXdr, 'base64').result().results()
          const op = results[index]?.tr()
          if (op?.switch().name === 'pathPaymentStrictSend') {
            const success = op.pathPaymentStrictSendResult().success()
            // Stroops → units, in Decimal (AGENT.md §4.1).
            amount = new Decimal(success.last().amount().toString()).div('10000000').toFixed()
          }
        } catch {
          amount = null
        }
      }
      return { asset: ref(operation.destAsset), amount }
    }
  }
  return null
}

/** The result code Horizon reported, never the raw error. AGENT.md §4.4. */
export function horizonResultCode(error: unknown): string {
  const codes = (
    error as {
      response?: { data?: { extras?: { result_codes?: { transaction?: string; operations?: string[] } } } }
    }
  )?.response?.data?.extras?.result_codes
  if (!codes) return 'submission_failed'
  const operation = codes.operations?.find((code) => code !== 'op_success')
  return operation ?? codes.transaction ?? 'submission_failed'
}

/* ── the exported claim path: each phase in a span, each outcome counted (#53) ── */

export const resolveLink = observedClaim('resolve', resolveLinkUnobserved)
function withSourceRefusal<A extends unknown[], T>(fn: (...args: A) => Promise<Outcome<T>>) {
  return async (...args: A): Promise<Outcome<T>> => {
    try { return await fn(...args) }
    catch (error) {
      if (error instanceof SourceCoordinationError) return { kind: 'unavailable', detail: error.message }
      throw error
    }
  }
}

/**
 * Analytics: the reason a refused claim is counted under, or null when it is
 * not a failure. `not-ready` is the page waiting for a ledger, and `locked` a
 * vesting link opened before its next unlock (D1): nothing was built and the
 * same link works later.
 */
export function claimFailureReason(outcome: { kind: string; reason?: string }): string | null {
  if (outcome.kind === 'ok' || outcome.kind === 'not-found') return null
  if (outcome.kind !== 'conflict') return 'unavailable'
  if (outcome.reason === 'not-ready' || outcome.reason === 'locked') return null
  return outcome.reason ?? 'refused'
}

/** Analytics: counts attempts, so a retry counts again. */
function countedClaim<A extends [ephemeralPublicKey: string, ...rest: unknown[]], T>(fn: (...args: A) => Promise<Outcome<T>>, onOk?: 'claim_started') {
  return async (...args: A): Promise<Outcome<T>> => {
    const outcome = await fn(...args)
    if (outcome.kind === 'ok') { if (onOk) trackClaim(onOk, args[0]) }
    else { const reason = claimFailureReason(outcome); if (reason) trackClaim('claim_failed', args[0], reason) }
    return outcome
  }
}

export const prepareMaterialise = observedClaim('materialise', countedClaim(withSourceRefusal(prepareMaterialiseUnobserved)))
export const prepareClaim = observedClaim('claim', countedClaim(withSourceRefusal(prepareClaimUnobserved), 'claim_started'))
export const quoteReceiveAs = observedClaim('quote', quoteReceiveAsUnobserved)
export const submitClaim = observedClaim('submit', countedClaim(submitClaimUnobserved))
