import { describe, expect, it } from 'vitest'
import { MAX_TRANCHES, parseTrancheSchedule, payoutSchedule } from '@/lib/campaign/tranches'

const campaignExpiresAt = new Date('2027-03-01T00:00:00.000Z')
const tranche = (amount: string, unlockAt: string | undefined, expiresAt = '2027-02-28T00:00:00.000Z') => ({ amount, ...(unlockAt ? { unlockAt } : {}), expiresAt })
const four = [
  tranche('25', undefined),
  tranche('25', '2027-01-01T00:00:00.000Z'),
  tranche('25', '2027-01-15T00:00:00.000Z'),
  tranche('25', '2027-02-01T00:00:00.000Z'),
]
const parse = (input: unknown, total = '100') => parseTrancheSchedule(input, { total, campaignExpiresAt })

describe('parseTrancheSchedule', () => {
  it('accepts four tranches that sum to the link amount, numbered in order', () => {
    const result = parse(four)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.tranches.map((t) => t.index)).toEqual([1, 2, 3, 4])
    expect(result.tranches[0]!.unlockAt).toBeNull()
    expect(result.tranches[1]!.unlockAt).toEqual(new Date('2027-01-01T00:00:00.000Z'))
  })

  it('compares the sum as money, not as text', () => {
    expect(parse([tranche('0.1', undefined), tranche('0.2', undefined)], '0.3000000').ok).toBe(true)
  })

  it(`rejects more than ${MAX_TRANCHES} tranches and an empty schedule`, () => {
    expect(parse([...four, tranche('1', undefined)], '101')).toEqual({ ok: false, error: 'schedule allows at most 4 tranches' })
    expect(parse([], '0')).toEqual({ ok: false, error: 'schedule needs at least one tranche' })
  })

  it('rejects non-positive amounts and amounts beyond 7 decimals', () => {
    for (const amount of ['0', '0.0000000', '-1', '1.00000001', '1e3', '']) {
      const result = parse([tranche(amount, undefined)], '1')
      expect(result.ok, amount).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/^tranche 1 amount/)
    }
  })

  it('rejects an unlock at or after expiry', () => {
    expect(parse([tranche('100', '2027-02-28T00:00:00.000Z')])).toEqual({ ok: false, error: 'tranche 1 unlocks at or after it expires' })
    expect(parse([tranche('100', '2027-02-28T00:00:01.000Z')]).ok).toBe(false)
  })

  it('rejects a tranche that outlives the campaign', () => {
    expect(parse([tranche('100', undefined, '2027-03-01T00:00:01.000Z')])).toEqual({ ok: false, error: 'tranche 1 expires after the campaign' })
  })

  it('rejects a schedule that does not sum to the link amount', () => {
    expect(parse(four, '99')).toEqual({ ok: false, error: 'tranches sum to 100, not the link amount 99' })
  })

  it('rejects unknown keys and bad dates', () => {
    expect(parse([{ ...tranche('100', undefined), secret: 'x' }]).ok).toBe(false)
    expect(parse([tranche('100', 'tomorrow')]).ok).toBe(false)
  })
})

describe('payoutSchedule', () => {
  const balanceId = '00000000' + 'ab'.repeat(32)

  it('reads a single-payout link as one tranche on its own balance and amount', () => {
    const link = { amount: '12.5000000', balanceId, status: 'ACTIVE' as const }
    expect(payoutSchedule(link, campaignExpiresAt)).toEqual([
      { index: 1, amount: '12.5000000', unlockAt: null, expiresAt: campaignExpiresAt, balanceId, status: 'ACTIVE' },
    ])
    expect(payoutSchedule({ ...link, tranches: [] }, campaignExpiresAt)).toHaveLength(1)
  })

  it('returns tranche rows in index order', () => {
    const rows = [2, 1].map((index) => ({ index, amount: '50', unlockAt: null, expiresAt: campaignExpiresAt, balanceId: null, status: 'PENDING' as const }))
    expect(payoutSchedule({ amount: '100', balanceId: null, status: 'PENDING' as const, tranches: rows }, campaignExpiresAt).map((t) => t.index)).toEqual([1, 2])
  })
})
