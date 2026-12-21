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
import { isStellarAmount } from '@/lib/stellar/amount'

/** Month 1 SOW, D1: at most four balances per link. */
export const MAX_TRANCHES = 4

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
