/**
 * Sends the events in ./events.ts to PostHog. docs/analytics.md.
 *
 * Off until POSTHOG_KEY and ANALYTICS_SALT are both set. Never awaited and never
 * throws: a payment or a claim does not wait for, or fail with, a counter.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { env } from '@/lib/config/env'
import { logger } from '@/lib/config/logger'
import { prisma } from '@/lib/db/client'
import { policyFromRow } from '@/lib/api/claim-policy'
import { EVENTS, amountBand, assetOf, type CampaignEvent, type ClaimEvent } from './events'

/** PostHog Cloud, or a local stand-in for tests. Nowhere else receives events. */
const HOST = /^(https:\/\/(us|eu)\.i\.posthog\.com|http:\/\/127\.0\.0\.1:\d+)$/

let warned = false

export function analyticsOn(): boolean {
  if (!env.POSTHOG_KEY) return false
  const ready = env.ANALYTICS_SALT.length >= 32 && HOST.test(env.POSTHOG_HOST)
  if (!ready && !warned) {
    warned = true
    logger.warn('analytics is off: ANALYTICS_SALT needs 32 or more characters, and POSTHOG_HOST must be a PostHog Cloud address')
  }
  return ready
}

/** One way: without ANALYTICS_SALT nobody can turn this back into, or test it against, a Kleym ID. */
function hashed(kind: 'user' | 'team', id: string): string {
  return createHmac('sha256', env.ANALYTICS_SALT).update(`${kind}:${id}`).digest('hex').slice(0, 32)
}

/** `who` is null for a recipient: each claim event stands alone and cannot be joined to another. */
export function track(event: keyof typeof EVENTS, properties: Record<string, unknown>, who: { userId: string; organizationId: string | null } | null): void {
  if (!analyticsOn()) return
  const allowed = EVENTS[event].safeParse(properties)
  if (!allowed.success) {
    logger.error({ event }, 'analytics event did not match its allow-list and was not sent')
    return
  }
  void fetch(`${env.POSTHOG_HOST}/i/v0/e/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: env.POSTHOG_KEY,
      event,
      distinct_id: who ? hashed('user', who.userId) : randomUUID(),
      timestamp: new Date().toISOString(),
      properties: {
        ...allowed.data,
        ...(who?.organizationId ? { team: hashed('team', who.organizationId) } : {}),
        $process_person_profile: false,
        $geoip_disable: true,
      },
    }),
    signal: AbortSignal.timeout(3000),
  }).then(
    (response) => { if (!response.ok) logger.warn({ event, status: response.status }, 'PostHog refused an analytics event') },
    () => logger.warn({ event }, 'PostHog could not be reached'),
  )
}

const lookupFailed = (event: string) => () => logger.warn({ event }, 'analytics event could not be read')

/** Counted against the organizer who made the campaign, so one person's steps join up. */
export function trackCampaign(event: CampaignEvent, campaignId: string): void {
  if (!analyticsOn()) return
  void prisma.campaign
    .findUniqueOrThrow({ where: { id: campaignId }, select: { userId: true, organizationId: true, claimPolicy: true, amountPerLink: true, assetCode: true, linkCount: true, network: true } })
    .then((row) => track(event, {
      policy: policyFromRow(row.claimPolicy), amount: amountBand(row.amountPerLink.toString()), asset: assetOf(row.assetCode), people: row.linkCount, network: row.network,
    }, row))
    .catch(lookupFailed(event))
}

export function trackClaim(event: ClaimEvent, ephemeralPublicKey: string, reason?: string): void {
  if (!analyticsOn()) return
  void prisma.claimLink
    .findUnique({ where: { ephemeralPublicKey }, select: { campaign: { select: { claimPolicy: true, assetCode: true, network: true } } } })
    .then((row) => {
      if (row) track(event, { policy: policyFromRow(row.campaign.claimPolicy), asset: assetOf(row.campaign.assetCode), network: row.campaign.network, ...(reason ? { reason } : {}) }, null)
    })
    .catch(lookupFailed(event))
}
