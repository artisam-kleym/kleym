import { describe, expect, it } from 'vitest'
import { claimFailureReason } from '@/lib/api/claims'

/*
 * Analytics counts refused claims (docs/analytics.md). A vesting link opened
 * before its next unlock (D1, #160) is refused `locked` with nothing built:
 * the same link works later, so it is not a failed claim.
 */
describe('which refused claims count as failures', () => {
  it('does not count waiting for a ledger or for the next unlock', () => {
    expect(claimFailureReason({ kind: 'conflict', reason: 'not-ready' })).toBeNull()
    expect(claimFailureReason({ kind: 'conflict', reason: 'locked' })).toBeNull()
    expect(claimFailureReason({ kind: 'ok' })).toBeNull()
    expect(claimFailureReason({ kind: 'not-found' })).toBeNull()
  })

  it('counts every other refusal under its reason', () => {
    expect(claimFailureReason({ kind: 'conflict', reason: 'expired' })).toBe('expired')
    expect(claimFailureReason({ kind: 'conflict', reason: 'already-claimed' })).toBe('already-claimed')
    expect(claimFailureReason({ kind: 'conflict' })).toBe('refused')
    expect(claimFailureReason({ kind: 'unavailable' })).toBe('unavailable')
  })
})
