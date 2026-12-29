import { describe, expect, it } from 'vitest'
import Decimal from 'decimal.js'
import { computeCost } from '@/lib/campaign/cost'
import { EXPIRY_PRESETS, presetExpiry } from '@/lib/campaign/expiry'
import { MAX_TRANCHES, evenShares, halfwayTo, heldAmount, parseTrancheSchedule, payoutSchedule, splitIntoTranches, starterPlan, toComeAmount, vestingPlanProblem } from '@/lib/campaign/tranches'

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

describe('splitIntoTranches', () => {
  const expiresAt = '2027-03-01T00:00:00.000Z'
  const plan = (shares: string[]) => shares.map((share, i) => ({ share, unlockAt: i === 0 ? null : `2027-01-0${i + 1}T00:00:00.000Z` }))

  it('splits by percentage, rounds down and gives the remainder to the last tranche', () => {
    const tranches = splitIntoTranches('10', plan(['33.3333333', '33.3333333', '33.3333334']), expiresAt)
    expect(tranches.map((t) => t.amount)).toEqual(['3.3333333', '3.3333333', '3.3333334'])
    expect(tranches[0]).not.toHaveProperty('unlockAt')
    expect(tranches[1]!.unlockAt).toBe('2027-01-02T00:00:00.000Z')
    expect(parseTrancheSchedule(tranches, { total: '10', campaignExpiresAt: new Date(expiresAt) }).ok).toBe(true)
  })

  it('always sums to the link amount exactly', () => {
    for (const total of ['0.0000004', '1', '7.1234567', '922337203685.4775807']) {
      const sum = splitIntoTranches(total, plan(['25', '25', '25', '25']), expiresAt).reduce((acc, t) => acc.plus(t.amount), new Decimal(0))
      expect(sum.equals(total)).toBe(true)
    }
  })

  it('leaves a zero tranche for parseTrancheSchedule to refuse', () => {
    const tranches = splitIntoTranches('0.0000001', plan(['50', '50']), expiresAt)
    expect(parseTrancheSchedule(tranches, { total: '0.0000001', campaignExpiresAt: new Date(expiresAt) }).ok).toBe(false)
  })
})

describe('vestingPlanProblem', () => {
  const expiresAt = '2027-03-01T00:00:00.000Z'
  it('accepts 2 to 4 ordered tranches summing to 100%', () => {
    expect(vestingPlanProblem([{ share: '50', unlockAt: null }, { share: '50', unlockAt: '2027-01-01T00:00:00.000Z' }], expiresAt)).toBeNull()
  })
  it('names what is wrong', () => {
    expect(vestingPlanProblem([{ share: '100', unlockAt: null }], expiresAt)).toBe('Use 2 to 4 tranches.')
    expect(vestingPlanProblem([{ share: '60', unlockAt: null }, { share: '50', unlockAt: null }], expiresAt)).toBe('The percentages add up to 110%, not 100%.')
    expect(vestingPlanProblem([{ share: '', unlockAt: null }, { share: '100', unlockAt: null }], expiresAt)).toBe('Tranche 1 needs a percentage.')
    expect(vestingPlanProblem([{ share: '50', unlockAt: null }, { share: '50', unlockAt: '' }], expiresAt)).toBe('Tranche 2 needs an unlock date and time.')
    expect(vestingPlanProblem([{ share: '50', unlockAt: null }, { share: '50', unlockAt: expiresAt }], expiresAt)).toBe('Tranche 2 must unlock before the campaign expires.')
    expect(vestingPlanProblem([{ share: '50', unlockAt: '2027-02-01T00:00:00.000Z' }, { share: '50', unlockAt: '2027-01-01T00:00:00.000Z' }], expiresAt)).toMatch(/unlock order/)
  })
})

describe('what a split prize still holds', () => {
  const now = new Date('2027-01-10T00:00:00Z'), past = new Date('2027-01-05T00:00:00Z'), future = new Date('2027-02-01T00:00:00Z')
  const part = (status: string, amount: string, expiresAt = future) => ({ status, amount, unlockAt: null, expiresAt })
  const link = { amount: '400', tranches: [part('CLAIMED', '100'), part('RECLAIMED', '50'), part('ACTIVE', '100'), part('ACTIVE', '150', past)] }
  it('counts only the parts not yet claimed or returned', () => { expect(heldAmount(link)).toBe('250') })
  it('leaves out a lapsed part when saying what is still to come', () => { expect(toComeAmount(link, now)).toBe('100') })
  it('is the whole amount for a prize that is not split', () => {
    expect(heldAmount({ amount: '1.5000000', tranches: [] })).toBe('1.5')
    expect(toComeAmount({ amount: '1.5000000' }, now)).toBe('1.5')
  })
})

describe('evenShares', () => {
  const step = { share: '', unlockAt: null }
  it.each([[2, ['50', '50']], [3, ['33.33', '33.33', '33.34']], [4, ['25', '25', '25', '25']]])('shares %i tranches out to exactly 100%%', (count, shares) => {
    const plan = evenShares(Array.from({ length: count }, () => step))
    expect(plan.map((s) => s.share)).toEqual(shares)
    expect(vestingPlanProblem(plan, '2027-03-01T00:00:00.000Z')).toBeNull()
  })
  it('keeps each unlock time', () => {
    expect(evenShares([step, { share: '90', unlockAt: '2027-01-01T00:00:00.000Z' }])[1]).toEqual({ share: '50', unlockAt: '2027-01-01T00:00:00.000Z' })
  })
})

describe('starterPlan', () => {
  const now = Date.parse('2026-12-24T01:44:30.000Z')
  it.each(EXPIRY_PRESETS)('is valid as offered with the $label expiry, and after "Set a time"', ({ id }) => {
    // The expiry is fixed when it is chosen; vesting is turned on a little later.
    const expiresAt = new Date(presetExpiry(id, now - 180_000)).toISOString()
    const plan = starterPlan(expiresAt, now)
    expect(vestingPlanProblem(plan, expiresAt)).toBeNull()
    expect(Date.parse(plan[1]!.unlockAt!)).toBeGreaterThan(now)
    const timed = [{ ...plan[0]!, unlockAt: halfwayTo(plan[1]!.unlockAt, now) }, plan[1]!]
    expect(vestingPlanProblem(timed, expiresAt)).toBeNull()
    expect(Date.parse(timed[0]!.unlockAt!)).toBeGreaterThan(now)
  })
  it('asks for a time when there is no valid expiry', () => {
    expect(starterPlan(null, now)[1]!.unlockAt).toBe('')
  })
})

describe('computeCost with tranches', () => {
  const base = { amountPerLink: '10', reservePerLink: '1', maxOpsPerBatch: 90, baseFeeStroops: '100', sponsored: true }

  it('counts reserve and fees per claimable balance, not per link', () => {
    // A sponsored balance with two claimants reserves 2 x 0.5 XLM; the reserve endpoint reports 1 per balance.
    const cost = computeCost({ ...base, linkCount: 1, tranchesPerLink: 4 })
    expect(cost).toMatchObject({ balances: 4, totalReserve: '4', totalAmount: '10', batches: 1, signatures: 1 })
    expect(cost.totalFee).toBe('0.00006') // (4 balances + 2 sponsorship ops) x 100 stroops
  })

  it('keeps a link and its tranches in one signature: 22 four-tranche links per sponsored batch', () => {
    expect(computeCost({ ...base, linkCount: 22, tranchesPerLink: 4 }).signatures).toBe(1)
    expect(computeCost({ ...base, linkCount: 23, tranchesPerLink: 4 }).signatures).toBe(2)
  })

  it('is unchanged without tranches', () => {
    expect(computeCost({ ...base, linkCount: 89 })).toMatchObject({ balances: 89, totalReserve: '89', signatures: 2 })
  })
})
