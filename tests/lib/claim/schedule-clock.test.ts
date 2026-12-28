import { describe, expect, it } from 'vitest'
import type { ScheduleEntry } from '@/lib/campaign/tranches'
import { MAX_UNLOCK_WAIT_MS, UNLOCK_GRACE_MS, msUntilNextUnlock, unlockDue } from '@/lib/claim/schedule-clock'

const now = Date.parse('2026-12-28T06:00:00Z')
const at = (ms: number) => new Date(now + ms).toISOString()
const schedule: ScheduleEntry[] = [
  { index: 0, amount: '0.25', unlockAt: null, state: 'claimed' },
  { index: 1, amount: '0.25', unlockAt: at(-1_000), state: 'locked' },
  { index: 2, amount: '0.25', unlockAt: at(60_000), state: 'locked' },
  { index: 3, amount: '0.25', unlockAt: at(120_000), state: 'expired' },
]

describe('unlockDue', () => {
  it('moves only locked parts whose unlock time has passed', () => {
    expect(unlockDue(schedule, now).map((t) => t.state)).toEqual(['claimed', 'unlocked', 'locked', 'expired'])
  })

  it('returns the same array when nothing changes, so the page does not re-render', () => {
    const settled = unlockDue(schedule, now)
    expect(unlockDue(settled, now)).toBe(settled)
  })
})

describe('msUntilNextUnlock', () => {
  it('waits for the earliest locked part, plus the grace for the ledger', () => {
    expect(msUntilNextUnlock(unlockDue(schedule, now), now)).toBe(60_000 + UNLOCK_GRACE_MS)
  })

  it('fires at once (after the grace) for a part already due', () => {
    expect(msUntilNextUnlock(schedule, now)).toBe(UNLOCK_GRACE_MS)
  })

  it('does not wait when nothing is locked or the unlock is beyond a browser timer', () => {
    expect(msUntilNextUnlock([{ index: 0, amount: '1', unlockAt: null, state: 'unlocked' }], now)).toBeNull()
    expect(msUntilNextUnlock([{ index: 0, amount: '1', unlockAt: at(MAX_UNLOCK_WAIT_MS + 1), state: 'locked' }], now)).toBeNull()
  })
})
