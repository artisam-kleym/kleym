import type { ScheduleEntry } from '@/lib/campaign/tranches'

/**
 * The claim page reads a vesting link's schedule once. Left open across an
 * unlock, it would keep the Claim button disabled until the link was opened
 * again (#179 F8). These two helpers let the page move a locked part to
 * unlocked when its time passes. The server still decides: prepare checks the
 * latest ledger's close time and answers `locked` if the page is early, so a
 * fast device clock costs one refused attempt, never a claim.
 */

/** Passed unlock times become unlocked; every other entry is returned as is. */
export function unlockDue(schedule: ScheduleEntry[], nowMs: number): ScheduleEntry[] {
  let changed = false
  const next = schedule.map((t) => {
    if (t.state !== 'locked' || !t.unlockAt || Date.parse(t.unlockAt) > nowMs) return t
    changed = true
    return { ...t, state: 'unlocked' as const }
  })
  return changed ? next : schedule
}

/** The page waits at most a day (a choice, well inside the browser's timer limit); a later unlock is left for the next visit. */
export const MAX_UNLOCK_WAIT_MS = 24 * 60 * 60 * 1000
/** Lands just after the ledger can close past the unlock time. */
export const UNLOCK_GRACE_MS = 6_000

/** How long to wait before the next locked part unlocks, or null when there is none to wait for. */
export function msUntilNextUnlock(schedule: ScheduleEntry[], nowMs: number): number | null {
  const times = schedule
    .filter((t) => t.state === 'locked' && t.unlockAt)
    .map((t) => Date.parse(t.unlockAt!))
    .filter((ms) => Number.isFinite(ms))
  if (times.length === 0) return null
  const wait = Math.max(0, Math.min(...times) - nowMs) + UNLOCK_GRACE_MS
  return wait > MAX_UNLOCK_WAIT_MS ? null : wait
}
