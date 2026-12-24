import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

const row = vi.hoisted(() => ({ campaign: vi.fn(), link: vi.fn() }))
const config = vi.hoisted(() => ({ POSTHOG_KEY: '', POSTHOG_HOST: 'https://us.i.posthog.com', ANALYTICS_SALT: '' }))
vi.mock('@/lib/db/client', () => ({ prisma: { campaign: { findUniqueOrThrow: row.campaign }, claimLink: { findUnique: row.link } } }))
vi.mock('@/lib/redis/client', () => ({ redis: {} }))
vi.mock('@/lib/config/env', async (original) => ({ ...(await original<object>()), env: config }))

import { amountBand, assetOf, pageOf } from '@/lib/analytics/events'
import { analyticsOn, track, trackCampaign, trackClaim } from '@/lib/analytics/server'

const posted = vi.fn()
const who = { userId: 'user-1', organizationId: 'team-1' }
const sent = () => posted.mock.calls.map(([, init]) => JSON.parse(init.body))

beforeEach(() => {
  Object.assign(config, { POSTHOG_KEY: 'phc_test', POSTHOG_HOST: 'https://us.i.posthog.com', ANALYTICS_SALT: 'x'.repeat(32) })
  posted.mockReset().mockResolvedValue({ ok: true })
  row.campaign.mockReset()
  row.link.mockReset()
  vi.stubGlobal('fetch', posted)
})
afterEach(() => vi.unstubAllGlobals())

describe('analytics stays off', () => {
  it.each([{ POSTHOG_KEY: '' }, { ANALYTICS_SALT: '' }, { ANALYTICS_SALT: 'short' }, { POSTHOG_HOST: 'https://evil.example' }, { POSTHOG_HOST: 'https://us.i.posthog.com.evil.example' }])('with %o, and reads nothing', (change) => {
    Object.assign(config, change)
    expect(analyticsOn()).toBe(false)
    track('send_prizes_step', { step: 1 }, who)
    trackCampaign('campaign_paid', 'c1')
    trackClaim('claim_started', 'G')
    expect(posted).not.toHaveBeenCalled()
    expect(row.campaign).not.toHaveBeenCalled()
    expect(row.link).not.toHaveBeenCalled()
  })
})

describe('what leaves Kleym', () => {
  it('hashes the organizer, the same way every time, and differently per salt', () => {
    track('send_prizes_step', { step: 2 }, who)
    track('send_prizes_step', { step: 3 }, who)
    config.ANALYTICS_SALT = 'y'.repeat(32)
    track('send_prizes_step', { step: 4 }, who)
    const [a, b, c] = sent()
    expect(a.distinct_id).toMatch(/^[0-9a-f]{32}$/)
    expect(b.distinct_id).toBe(a.distinct_id)
    expect(c.distinct_id).not.toBe(a.distinct_id)
    expect(JSON.stringify(sent())).not.toMatch(/user-1|team-1/)
    expect(a.properties.$process_person_profile).toBe(false)
  })

  it('sends a campaign as bands and counts, never as itself', async () => {
    row.campaign.mockResolvedValue({ ...who, claimPolicy: 'EMAIL', amountPerLink: '25.5', assetCode: 'ACME', linkCount: 40, network: 'testnet', name: 'Private name' })
    trackCampaign('campaign_paid', 'campaign-1')
    await vi.waitFor(() => expect(posted).toHaveBeenCalled())
    const { team, $process_person_profile, $geoip_disable, ...properties } = sent()[0].properties
    expect(properties).toEqual({ policy: 'email', amount: '10 to 100', asset: 'other', people: 40, network: 'testnet' })
    expect([typeof team, $process_person_profile, $geoip_disable]).toEqual(['string', false, true])
    expect(JSON.stringify(sent())).not.toMatch(/Private|ACME|25\.5|campaign-1/)
  })

  it('gives every claim event its own ID and no key', async () => {
    const pk = Keypair.random().publicKey()
    row.link.mockResolvedValue({ campaign: { claimPolicy: 'OPEN', assetCode: 'USDC', network: 'testnet' } })
    trackClaim('claim_started', pk)
    trackClaim('claim_failed', pk, 'quote-missed')
    await vi.waitFor(() => expect(posted).toHaveBeenCalledTimes(2))
    const [started, failed] = sent()
    expect(started.distinct_id).not.toBe(failed.distinct_id)
    expect(started.properties.team).toBeUndefined()
    expect(failed.properties.reason).toBe('quote-missed')
    expect(JSON.stringify(sent())).not.toContain(pk)
  })

  it('drops an event with anything outside the allow-list', () => {
    for (const extra of [{ email: 'a@b.co' }, { link: '/claim#s=x' }, { step: 9 }]) track('send_prizes_step', { step: 1, ...extra }, who)
    track('claim_failed', { policy: 'open', asset: 'XLM', network: 'testnet', reason: Keypair.random().secret() }, null)
    expect(posted).not.toHaveBeenCalled()
  })

  it('never throws when PostHog or the database is down', async () => {
    posted.mockRejectedValue(new Error('offline'))
    row.campaign.mockRejectedValue(new Error('offline'))
    expect(() => { track('send_prizes_step', { step: 1 }, who); trackCampaign('campaign_paid', 'c1') }).not.toThrow()
    await new Promise((done) => setTimeout(done))
  })
})

describe('pages and values', () => {
  it('counts a page by its route and ignores the rest', () => {
    expect(pageOf('/campaigns/cmtxv21d2000j5qbuxomzwndl')).toBe('/campaigns/[id]')
    expect(pageOf('/campaigns/cmtxv21d2000j5qbuxomzwndl/links')).toBe('/campaigns/[id]/links')
    expect(pageOf('/campaigns/new')).toBe('/campaigns/new')
    for (const path of ['/claim', '/invite/abc', '/login', '/admin/users', '/campaigns/a@b.co', '/dashboard?x=1']) expect(pageOf(path)).toBeNull()
  })
  it('puts amounts in bands at their edges', () => {
    expect(['0.9999999', '1', '10', '999.9999999', '1000'].map(amountBand)).toEqual(['under 1', '1 to 10', '10 to 100', '100 to 1000', '1000 or more'])
    expect(['XLM', 'USDC', 'ACME'].map(assetOf)).toEqual(['XLM', 'USDC', 'other'])
  })
})
