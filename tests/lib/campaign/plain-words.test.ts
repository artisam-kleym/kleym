import { describe, expect, it } from 'vitest'
import { campaignState, claimProgress, claimRule, linkState, prizeSummary } from '@/lib/campaign/plain-words'

const now = new Date('2026-12-22T00:00:00Z')
const later = new Date('2026-12-29T00:00:00Z')
const row = { status: 'ACTIVE', claimed: 1, linkCount: 2, parts: null as { claimed: number; total: number } | null, suspendedAt: null, expiresAt: later, finished: false }

describe('plain words', () => {
  it('describes who gets what', () => {
    const terms = { linkCount: 4, amountPerLink: '10', assetCode: 'USDC', variableAmounts: false }
    expect(prizeSummary(terms)).toBe('4 people, 10 USDC each')
    expect(prizeSummary({ ...terms, linkCount: 1 })).toBe('1 person, 10 USDC')
    expect(prizeSummary({ ...terms, variableAmounts: true })).toBe('4 people, different amounts of USDC')
    expect(claimRule('CODE')).toContain('secret code')
  })

  it('names the campaign state, and never hides money that can come back', () => {
    const label = (over: Partial<Omit<typeof row, 'suspendedAt'>> & { suspendedAt?: Date }) => campaignState({ ...row, ...over }, now).label
    expect(label({})).toBe('Waiting')
    expect(label({ suspendedAt: now })).toBe('Turned off')
    expect(label({ claimed: 2, finished: true })).toBe('All claimed')
    expect(label({ expiresAt: now })).toBe('Money to take back')
    expect(label({ expiresAt: now, suspendedAt: now })).toBe('Money to take back')
    expect(label({ status: 'DRAFT' })).toBe('Not paid yet')
    expect(label({ status: 'CREATING' })).toBe('Not finished')
    expect(label({ status: 'RECLAIMED', expiresAt: now, finished: true })).toBe('Money returned')
    expect(label({ status: 'EXPIRED', expiresAt: now, finished: true })).toBe('Ended')
  })

  it('never calls a split prize all claimed while a part is unclaimed', () => {
    const split = { ...row, status: 'EXPIRED', claimed: 1, linkCount: 1, expiresAt: now, parts: { claimed: 3, total: 4 } }
    expect(campaignState(split, now).label).toBe('Money to take back')
    expect(campaignState({ ...split, finished: true }, now).label).toBe('Ended')
    expect(campaignState({ ...split, status: 'RECLAIMED', finished: true }, now).label).toBe('Money returned')
    expect(campaignState({ ...split, parts: { claimed: 4, total: 4 }, finished: true }, now).label).toBe('All claimed')
    expect(claimProgress(split).label).toBe('3 of 4 parts claimed')
    expect(claimProgress(row).label).toBe('1 of 2 claimed')
  })

  it('names each link', () => {
    expect(linkState({ status: 'CLAIMED', suspendedAt: null, tranches: [{ status: 'CLAIMED' }, { status: 'ACTIVE' }] }, true).label).toBe('Partly claimed')
    expect(linkState({ status: 'CLAIMED', suspendedAt: null, tranches: [{ status: 'CLAIMED' }] }, true).label).toBe('Claimed')
    expect(linkState({ status: 'ACTIVE', suspendedAt: null }, false).label).toBe('Waiting')
    expect(linkState({ status: 'ACTIVE', suspendedAt: now }, false).label).toBe('Turned off')
    expect(linkState({ status: 'ACTIVE', suspendedAt: null }, true).label).toBe('Expired')
    expect(linkState({ status: 'PENDING', suspendedAt: null }, true).label).toBe('Not paid yet')
    expect(linkState({ status: 'CLAIMED', suspendedAt: now }, true).label).toBe('Claimed')
  })
})
