/** Campaign state in an organizer's words. Shared by Home and the campaign page. */
export type HomeTab = 'active' | 'finished'
export type Tone = 'waiting' | 'done' | 'quiet'

const POLICY: Record<string, string> = {
  OPEN: 'Anyone with the link can claim.',
  CODE: 'Each person needs their link and their secret code.',
  EMAIL: 'Each person confirms their email to claim.',
  WALLET: 'Each prize can only go to the wallet you chose.',
  PASSKEY: 'Each person confirms with a passkey to claim.',
}

/** Progress in people, or in parts when a prize is split: a person can have some parts and not others. */
export function claimProgress(row: { claimed: number; linkCount: number; parts: { claimed: number; total: number } | null }): { claimed: number; total: number; label: string } {
  const { claimed, total } = row.parts ?? { claimed: row.claimed, total: row.linkCount }
  return { claimed, total, label: `${claimed} of ${total}${row.parts ? ' parts' : ''} claimed` }
}

interface Terms { linkCount: number; amountPerLink: string; assetCode: string; variableAmounts: boolean }

export function prizeSummary({ linkCount, amountPerLink, assetCode, variableAmounts }: Terms): string {
  const people = `${linkCount} ${linkCount === 1 ? 'person' : 'people'}`
  return variableAmounts ? `${people}, different amounts of ${assetCode}` : `${people}, ${amountPerLink} ${assetCode}${linkCount === 1 ? '' : ' each'}`
}

export const claimRule = (policy: string): string => POLICY[policy] ?? POLICY.OPEN!

export function campaignState(
  /** `finished` is the list query's answer (lib/api/campaign-list.ts): nothing is left for the sender to do. */
  row: { status: string; claimed: number; linkCount: number; parts: { claimed: number; total: number } | null; suspendedAt: Date | null; expiresAt: Date; finished: boolean },
  now: Date,
): { label: string; tone: Tone } {
  if (row.status === 'CANCELLED') return { label: 'Cancelled', tone: 'quiet' }
  if (row.status === 'RECLAIMED') return { label: 'Money returned', tone: 'quiet' }
  const progress = claimProgress(row)
  if (progress.total > 0 && progress.claimed >= progress.total) return { label: 'All claimed', tone: 'done' }
  if (row.finished) return { label: 'Ended', tone: 'quiet' }
  // Still open past the deadline means unclaimed money is waiting for its sender.
  if (row.expiresAt <= now) return { label: 'Money to take back', tone: 'waiting' }
  if (row.status === 'DRAFT') return { label: 'Not paid yet', tone: 'quiet' }
  if (row.status === 'CREATING' || row.status === 'PARTIAL') return { label: 'Not finished', tone: 'waiting' }
  return row.suspendedAt ? { label: 'Turned off', tone: 'quiet' } : { label: 'Waiting', tone: 'waiting' }
}

export function linkState(link: { status: string; suspendedAt: Date | null; tranches?: { status: string }[] }, expired: boolean): { label: string; tone: Tone } {
  switch (link.status) {
    case 'CLAIMED': return { label: link.tranches?.some((t) => t.status !== 'CLAIMED') ? 'Partly claimed' : 'Claimed', tone: 'done' }
    case 'RECLAIMED': return { label: 'Returned', tone: 'quiet' }
    case 'FAILED': return { label: 'Payment failed', tone: 'quiet' }
    case 'PENDING': return { label: 'Not paid yet', tone: 'quiet' }
  }
  if (expired || link.status === 'EXPIRED') return { label: 'Expired', tone: 'waiting' }
  return link.suspendedAt ? { label: 'Turned off', tone: 'quiet' } : { label: 'Waiting', tone: 'waiting' }
}
