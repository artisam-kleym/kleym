/**
 * Everything Kleym may tell PostHog. docs/analytics.md.
 *
 * An allow-list, like lib/observability/attributes.ts: every event names its
 * properties and every property is an enum, a band or a count. Nothing here can
 * hold a link, key, code, wallet, email, name or title, and an event that does
 * not match its schema exactly is not sent.
 */
import Decimal from 'decimal.js'
import { z } from 'zod'

export const AMOUNT_BANDS = ['under 1', '1 to 10', '10 to 100', '100 to 1000', '1000 or more'] as const

const campaign = z
  .object({
    policy: z.enum(['open', 'code', 'email', 'passkey', 'wallet']),
    amount: z.enum(AMOUNT_BANDS),
    asset: z.enum(['XLM', 'USDC', 'other']),
    people: z.number().int().nonnegative(),
    network: z.enum(['testnet', 'public']),
  })
  .strict()
const claim = campaign.pick({ policy: true, asset: true, network: true }).strict()

export const EVENTS = {
  campaign_created: campaign,
  links_saved: campaign,
  campaign_paid: campaign,
  campaign_partly_paid: campaign,
  campaign_turned_off: campaign,
  link_turned_off: campaign,
  money_taken_back: campaign,
  claim_started: claim,
  claim_succeeded: claim,
  claim_failed: claim.extend({ reason: z.string().regex(/^[a-z]+(-[a-z]+)*$/).max(40) }).strict(),
  send_prizes_step: z.object({ step: z.number().int().min(1).max(4) }).strict(),
  $pageview: z.object({ $pathname: z.string(), $current_url: z.url() }).strict(),
} as const

export type CampaignEvent = 'campaign_created' | 'links_saved' | 'campaign_paid' | 'campaign_partly_paid' | 'campaign_turned_off' | 'link_turned_off' | 'money_taken_back'
export type ClaimEvent = 'claim_started' | 'claim_succeeded' | 'claim_failed'

/** The organizer pages that are counted, by route. An ID never leaves with the page. */
const PAGES = [
  '/dashboard', '/campaigns', '/campaigns/new', '/campaigns/[id]', '/campaigns/[id]/links',
  '/history', '/approvals', '/templates', '/templates/[id]', '/settings',
]

/** `/campaigns/cmtx…` → `/campaigns/[id]`; null for any page not listed above. */
export function pageOf(pathname: string): string | null {
  if (PAGES.includes(pathname)) return pathname
  return PAGES.find((page) => page.includes('[id]') && new RegExp(`^${page.replace('[id]', '[a-z0-9]+')}$`).test(pathname)) ?? null
}

export function amountBand(amount: string): (typeof AMOUNT_BANDS)[number] {
  const index = [1, 10, 100, 1000].findIndex((limit) => new Decimal(amount).lt(limit))
  return AMOUNT_BANDS[index === -1 ? 4 : index]!
}

/** A custom asset's code can name its team, so it is only ever `other`. */
export function assetOf(code: string): 'XLM' | 'USDC' | 'other' {
  return code === 'XLM' || code === 'USDC' ? code : 'other'
}
