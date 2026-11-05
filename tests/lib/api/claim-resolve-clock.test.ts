import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/claims/resolve/route'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api/claims', () => ({ resolveLink: lookup, unavailableLink: () => ({ status: 'unavailable' }) }))
vi.mock('@/lib/auth/rate-limit', () => ({ rateLimit: vi.fn(async () => ({ allowed: true })) }))
vi.mock('@/lib/config/logger', () => ({ logger: { error: vi.fn() } }))
afterEach(() => { vi.useRealTimers(); lookup.mockReset() })

describe('resolve provides verifier time without changing lookup privacy', () => {
  it.each(['claimable', 'unavailable', 'lookup-error'])('supplies the same public time header for %s', async outcome => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(1793885815000))
    if (outcome === 'lookup-error') lookup.mockRejectedValueOnce(new Error('fixture unavailable'))
    else lookup.mockResolvedValueOnce({ status: outcome })
    const response = await GET(new Request('https://kleym.example/api/claims/resolve?pk=' + 'G'.repeat(56)))
    expect(response.status).toBe(200)
    expect(response.headers.get('x-kleym-server-time')).toBe('1793885815')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ status: outcome === 'claimable' ? 'claimable' : 'unavailable' })
  })
})
