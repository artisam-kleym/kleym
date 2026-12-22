/**
 * POST /api/ingest — page views and wizard steps from a signed-in organizer.
 *
 * The browser talks only to Kleym; this builds the PostHog event itself from an
 * allow-list (docs/analytics.md). Always 204: the page has nothing to do about a
 * refused counter.
 */
import { z } from 'zod'
import { analyticsOn, track } from '@/lib/analytics/server'
import { pageOf } from '@/lib/analytics/events'
import { getSessionUser } from '@/lib/auth/session'
import { rateLimit } from '@/lib/auth/rate-limit'
import { env } from '@/lib/config/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('$pageview'), path: z.string().max(200) }).strict(),
  z.object({ event: z.literal('send_prizes_step'), step: z.number().int().min(1).max(4) }).strict(),
])

export async function POST(request: Request) {
  const done = () => new Response(null, { status: 204 })
  if (!analyticsOn()) return done()
  const user = await getSessionUser()
  if (!user) return done()
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return done()
  if (!(await rateLimit(`ingest:${user.id}`, 120, 60)).allowed) return done()

  const who = { userId: user.id, organizationId: user.activeOrganizationId }
  if (parsed.data.event === 'send_prizes_step') {
    track('send_prizes_step', { step: parsed.data.step }, who)
  } else {
    const page = pageOf(parsed.data.path)
    if (page) track('$pageview', { $pathname: page, $current_url: new URL(env.APP_URL).origin + page }, who)
  }
  return done()
}
