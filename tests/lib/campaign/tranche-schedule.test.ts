/** The claim page's view of a vesting schedule (D1, #160). */
import { describe, expect, it } from 'vitest'
import { scheduleView, trancheState } from '@/lib/campaign/tranches'

const unlock = new Date('2027-01-10T00:00:00Z')
const expiry = new Date('2027-02-01T00:00:00Z')

describe('trancheState', () => {
  it('is locked strictly before unlock and unlocked from the unlock instant, as the ledger predicate is', () => {
    const t = { unlockAt: unlock, expiresAt: expiry, status: 'ACTIVE' }
    expect(trancheState(t, new Date(unlock.getTime() - 1000))).toBe('locked')
    expect(trancheState(t, unlock)).toBe('unlocked')
  })
  it('is expired from its own expiry, and once returned', () => {
    expect(trancheState({ unlockAt: null, expiresAt: expiry, status: 'ACTIVE' }, expiry)).toBe('expired')
    expect(trancheState({ unlockAt: null, expiresAt: expiry, status: 'RECLAIMED' }, unlock)).toBe('expired')
  })
  it('claimed wins over every clock', () => {
    expect(trancheState({ unlockAt: unlock, expiresAt: expiry, status: 'CLAIMED' }, new Date('2030-01-01'))).toBe('claimed')
  })
})

describe('scheduleView', () => {
  it('orders by index and carries amounts as plain strings', () => {
    const view = scheduleView([
      { index: 2, amount: '2.5000000', unlockAt: unlock, expiresAt: expiry, status: 'ACTIVE' },
      { index: 1, amount: '2.5000000', unlockAt: null, expiresAt: expiry, status: 'CLAIMED' },
    ], new Date('2027-01-01T00:00:00Z'))
    expect(view).toEqual([
      { index: 1, amount: '2.5', unlockAt: null, state: 'claimed' },
      { index: 2, amount: '2.5', unlockAt: unlock.toISOString(), state: 'locked' },
    ])
  })
})
