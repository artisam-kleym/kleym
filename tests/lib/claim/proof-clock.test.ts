import { describe, expect, it } from 'vitest'
import { claimProofClock } from '@/lib/claim/proof-clock'

describe('claim proof server clock', () => {
  it('uses server time when a device is 44 seconds ahead or otherwise misconfigured', () => {
    const clock = claimProofClock('1793885815', 1000)!
    expect(clock(1000)).toBe(1793885905)
    expect(clock(61000)).toBe(1793885965)
  })
  it('advances across a long wallet approval without depending on a wall clock', () => {
    expect(claimProofClock('1793885815', 1000)!(601000)).toBe(1793886505)
  })
  it.each([null, '', 'invalid', 'NaN', '1793885815.1'])('refuses an unavailable server clock: %s', value => {
    expect(claimProofClock(value, 1000)).toBeNull()
  })
  it('refuses invalid monotonic readings', () => {
    expect(claimProofClock('1793885815', NaN)).toBeNull()
    const clock = claimProofClock('1793885815', 1000)!
    expect(() => clock(999)).toThrow('refresh its timing')
    expect(() => clock(Infinity)).toThrow('refresh its timing')
  })
})
