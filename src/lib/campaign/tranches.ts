/**
 * Vesting schedules (D1). A link pays either one claimable balance (the
 * original path, `ClaimLink.balanceId`) or up to four tranches, one balance
 * each, every one claimable by the link's key from its unlock time until its
 * expiry and by the sender afterwards.
 *
 * Amounts stay strings and Decimal throughout (AGENT.md §4.1).
 */
import { z } from 'zod'
import { Decimal } from 'decimal.js'
import type { Prisma } from '@/generated/prisma/client'
import { isStellarAmount } from '@/lib/stellar/amount'

/** Month 1 SOW, D1: at most four balances per link. */
export const MAX_TRANCHES = 4

/** A part whose balance is still on the ledger, as the database sees it. */
export const OPEN_PART = { status: { in: ['ACTIVE', 'EXPIRED'] } } satisfies Prisma.ClaimTrancheWhereInput

/**
 * Links with money the sender may still have to take back. A split prize reads
 * CLAIMED once no part can reach the recipient, while a part nobody claimed
 * still waits on the ledger, so the link's own status is not enough.
 */
export const HOLDS_MONEY = {
  OR: [{ status: { in: ['ACTIVE', 'EXPIRED'] } }, { status: 'CLAIMED', tranches: { some: OPEN_PART } }],
} satisfies Prisma.ClaimLinkWhereInput

const trancheInput = z
  .object({
    amount: z.string().refine(isStellarAmount, { message: 'must be a positive amount with at most 7 decimal places' }),
    unlockAt: z.iso.datetime().optional(),
    expiresAt: z.iso.datetime(),
  })
  .strict()

export type TrancheInput = z.input<typeof trancheInput>

/** A link's schedule as a request carries it; the cross-field rules are in `parseTrancheSchedule`. */
export const trancheScheduleSchema = z
  .array(trancheInput)
  .min(1, 'needs at least one tranche')
  .max(MAX_TRANCHES, `allows at most ${MAX_TRANCHES} tranches`)

export interface Tranche {
  index: number
  amount: string
  unlockAt: Date | null
  expiresAt: Date
}

/**
 * Parses a link's schedule. The tranches must sum to the link's `total`, and
 * none may outlive the campaign, whose `expiresAt` is when the reclaim sweep
 * looks at it.
 */
export function parseTrancheSchedule(
  input: unknown,
  bounds: { total: string; campaignExpiresAt: Date },
): { ok: true; tranches: Tranche[] } | { ok: false; error: string } {
  const parsed = trancheScheduleSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const where = issue.path.length ? `tranche ${Number(issue.path[0]) + 1} ${String(issue.path[1] ?? '')}`.trim() + ' ' : 'schedule '
    return { ok: false, error: `${where}${issue.message}` }
  }

  const tranches = parsed.data.map((t, i) => ({
    index: i + 1,
    amount: t.amount,
    unlockAt: t.unlockAt ? new Date(t.unlockAt) : null,
    expiresAt: new Date(t.expiresAt),
  }))
  for (const t of tranches) {
    if (t.unlockAt && t.unlockAt >= t.expiresAt) return { ok: false, error: `tranche ${t.index} unlocks at or after it expires` }
    if (t.expiresAt > bounds.campaignExpiresAt) return { ok: false, error: `tranche ${t.index} expires after the campaign` }
  }
  const sum = tranches.reduce((acc, t) => acc.plus(t.amount), new Decimal(0))
  if (!sum.equals(bounds.total)) return { ok: false, error: `tranches sum to ${sum.toFixed()}, not the link amount ${new Decimal(bounds.total).toFixed()}` }
  return { ok: true, tranches }
}

/** What reading code needs from a link to know what it pays and when. */
export interface ScheduledLink<Status extends string = string> {
  amount: { toString(): string } | string
  balanceId: string | null
  status: Status
  tranches?: {
    index: number
    amount: { toString(): string } | string
    unlockAt: Date | null
    expiresAt: Date
    balanceId: string | null
    status: Status
  }[]
}

export interface ScheduledPayout<Status extends string = string> extends Tranche {
  balanceId: string | null
  status: Status
}

/**
 * Every balance a link pays, in order. A link without tranche rows (every
 * link funded before D1) reads as one tranche on its own balance, unlocked
 * from funding until the campaign expires: the same balance ID and amount it
 * always had.
 */
export function payoutSchedule<Status extends string>(link: ScheduledLink<Status>, campaignExpiresAt: Date): ScheduledPayout<Status>[] {
  if (!link.tranches?.length) {
    return [{ index: 1, amount: link.amount.toString(), unlockAt: null, expiresAt: campaignExpiresAt, balanceId: link.balanceId, status: link.status }]
  }
  return [...link.tranches]
    .sort((a, b) => a.index - b.index)
    .map((t) => ({ index: t.index, amount: t.amount.toString(), unlockAt: t.unlockAt, expiresAt: t.expiresAt, balanceId: t.balanceId, status: t.status }))
}

/** One row of a campaign-wide vesting plan: a percentage of each link, unlocking at a time (or at funding). */
export interface VestingStep {
  /** Whole or decimal percentage, as typed. */
  share: string
  /** ISO time, or null for "at funding". */
  unlockAt: string | null
}

/** The minute halfway from now to a deadline, or '' (which asks for a time) without a valid deadline. */
export function halfwayTo(deadline: string | null, now = Date.now()): string {
  const end = Date.parse(deadline ?? '')
  return Number.isFinite(end) ? new Date(Math.floor((now + end) / 2 / 60_000) * 60_000).toISOString() : ''
}

/** Two halves: one at funding, one halfway to the campaign expiry, so it is valid whatever expiry was chosen. */
export function starterPlan(expiresAt: string | null, now = Date.now()): VestingStep[] {
  return [{ share: '50', unlockAt: null }, { share: '50', unlockAt: halfwayTo(expiresAt, now) }]
}

/** The plan shared out evenly to exactly 100%: two decimals, the last tranche takes what is left (33.33, 33.33, 33.34). */
export function evenShares(plan: VestingStep[]): VestingStep[] {
  const each = new Decimal(100).div(plan.length).toDecimalPlaces(2, Decimal.ROUND_DOWN)
  return plan.map((step, i) => ({ ...step, share: (i === plan.length - 1 ? new Decimal(100).minus(each.times(i)) : each).toFixed() }))
}

/**
 * Splits one link's amount by a campaign-wide plan. Each tranche is rounded
 * down to 7 places and the last takes the remainder, so the tranches always
 * sum to the link amount exactly. Every tranche expires with the campaign.
 */
export function splitIntoTranches(total: string, plan: VestingStep[], expiresAt: string): TrancheInput[] {
  const amount = new Decimal(total)
  let assigned = new Decimal(0)
  return plan.map((step, i) => {
    const part = i === plan.length - 1 ? amount.minus(assigned) : amount.times(step.share).div(100).toDecimalPlaces(7, Decimal.ROUND_DOWN)
    assigned = assigned.plus(part)
    return { amount: part.toFixed(), ...(step.unlockAt ? { unlockAt: step.unlockAt } : {}), expiresAt }
  })
}

/** Why a plan cannot be used, or null. Amount-level checks happen per link in `parseTrancheSchedule`. */
export function vestingPlanProblem(plan: VestingStep[], expiresAt: string): string | null {
  if (plan.length < 2 || plan.length > MAX_TRANCHES) return `Use 2 to ${MAX_TRANCHES} tranches.`
  let sum = new Decimal(0)
  for (const [i, step] of plan.entries()) {
    let share: Decimal
    try { share = new Decimal(step.share) } catch { return `Tranche ${i + 1} needs a percentage.` }
    if (!share.isFinite() || share.lte(0)) return `Tranche ${i + 1} needs a percentage above 0.`
    sum = sum.plus(share)
    if (step.unlockAt !== null && !Number.isFinite(Date.parse(step.unlockAt))) return `Tranche ${i + 1} needs an unlock date and time.`
    if (step.unlockAt && Date.parse(step.unlockAt) >= Date.parse(expiresAt)) return `Tranche ${i + 1} must unlock before the campaign expires.`
    if (i > 0 && (Date.parse(step.unlockAt ?? '') || 0) < (Date.parse(plan[i - 1]!.unlockAt ?? '') || 0)) return `Tranche ${i + 1} unlocks before tranche ${i}; list tranches in unlock order.`
  }
  if (!sum.equals(100)) return `The percentages add up to ${sum.toFixed()}%, not 100%.`
  return null
}

/** Where one tranche stands for its recipient. */
export type TrancheState = 'claimed' | 'locked' | 'unlocked' | 'expired'

interface PaidLink { amount: { toString(): string }; tranches?: { status: string; amount: { toString(): string }; unlockAt: Date | null; expiresAt: Date }[] }

const sumParts = (parts: { amount: { toString(): string } }[]) => parts.reduce((sum, t) => sum.plus(t.amount.toString()), new Decimal(0)).toFixed()

/** What a live link still holds, as the database sees it: the whole prize, or a split prize's parts not yet claimed or returned. */
export function heldAmount(link: PaidLink): string {
  if (!link.tranches?.length) return new Decimal(link.amount.toString()).toFixed()
  return sumParts(link.tranches.filter((t) => (OPEN_PART.status.in as string[]).includes(t.status)))
}

/** What the recipient can still claim from a live link, now or later: `heldAmount` without parts past their own expiry. */
export function toComeAmount(link: PaidLink, now: Date): string {
  if (!link.tranches?.length) return new Decimal(link.amount.toString()).toFixed()
  return sumParts(link.tranches.filter((t) => { const state = trancheState(t, now); return state === 'locked' || state === 'unlocked' }))
}

/** One tranche as the claim page shows it. Times are ISO strings, amounts strings. */
export interface ScheduleEntry {
  index: number
  amount: string
  unlockAt: string | null
  state: TrancheState
}

/**
 * Where a tranche stands at `now`. Expired tranches (past their own expiry,
 * or already returned) belong to the sender; a funded tranche is unlocked
 * from `unlockAt` on, exactly as its ledger predicate allows.
 */
export function trancheState(
  tranche: { unlockAt: Date | null; expiresAt: Date; status: string },
  now: Date,
): TrancheState {
  if (tranche.status === 'CLAIMED') return 'claimed'
  if (tranche.status === 'RECLAIMED' || tranche.status === 'EXPIRED' || tranche.expiresAt <= now) return 'expired'
  if (tranche.unlockAt && tranche.unlockAt > now) return 'locked'
  return 'unlocked'
}

/** A vesting link's schedule for the claim page, in tranche order. */
export function scheduleView(
  tranches: { index: number; amount: { toString(): string } | string; unlockAt: Date | null; expiresAt: Date; status: string }[],
  now: Date,
): ScheduleEntry[] {
  return [...tranches]
    .sort((a, b) => a.index - b.index)
    .map((t) => ({
      index: t.index,
      amount: new Decimal(t.amount.toString()).toFixed(),
      unlockAt: t.unlockAt?.toISOString() ?? null,
      state: trancheState(t, now),
    }))
}
