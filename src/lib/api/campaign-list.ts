/**
 * The two cross-campaign reads the sender surface has: `/campaigns` and
 * `/history`. SPEC.md §5.2.
 *
 * Both are aggregates over the caller's ORGANISATION's rows. `organizationId`
 * goes into the `where` of every query here, never into a filter afterwards
 * (AGENT.md §5.4) — and search runs inside that scope, so it can only ever
 * match that organisation's campaigns and cannot become an enumeration surface.
 *
 * The where-clauses and the query parsers are exported on their own so the
 * scoping is unit-testable without a database: a test that `organizationId` is in the
 * clause is the test that matters.
 */
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db/client'
import type { HomeTab } from '@/lib/campaign/plain-words'
import { HOLDS_MONEY } from '@/lib/campaign/tranches'
import { serialiseAmount } from './campaigns'
import { valuedAmount } from './valuations'

export const CAMPAIGN_STATUSES = [
  'DRAFT', 'CREATING', 'ACTIVE', 'PARTIAL', 'EXPIRED', 'RECLAIMED', 'CANCELLED',
] as const

const page = z.coerce.number().int().min(1).default(1)
const perPage = z.coerce.number().int().min(1).max(100).default(25)
/** An empty select or input submits `''`; that means "no filter", not an error. */
const blank = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const campaignListQuerySchema = z.object({
  q: blank(z.string().trim().max(100)),
  status: blank(z.enum(CAMPAIGN_STATUSES)),
  page,
  perPage,
})
export type CampaignListQuery = z.infer<typeof campaignListQuerySchema>

export const historyQuerySchema = z.object({
  campaignId: blank(z.string().max(64)),
  from: blank(z.coerce.date()),
  to: blank(z.coerce.date()),
  /** The reader's getTimezoneOffset(), so "from the 22nd" means their 22nd, not UTC's. */
  tz: z.coerce.number().int().min(-840).max(840).default(0),
  page,
  perPage,
})
export type HistoryQuery = z.infer<typeof historyQuerySchema>

/**
 * Parses a filter form field by field: a typo in one drops only that one.
 *
 * A whole-object parse fails on the first bad value, so a mistyped `to` date
 * would have thrown away the campaign filter with it and shown every row —
 * with the form still displaying what was typed. Each field is parsed on its
 * own and a failure falls back to that field's default.
 */
export function parseFilters<T extends z.ZodRawShape>(
  schema: z.ZodObject<T>,
  raw: Record<string, string>,
): z.infer<z.ZodObject<T>> {
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(schema.shape)) {
    const parsed = (field as z.ZodTypeAny).safeParse(raw[key])
    if (parsed.success) out[key] = parsed.data
    else {
      const fallback = (field as z.ZodTypeAny).safeParse(undefined)
      if (fallback.success) out[key] = fallback.data
    }
  }
  return out as z.infer<z.ZodObject<T>>
}

/**
 * Total order. Campaigns sharing a `createdAt` are the ordinary case —
 * Postgres `CURRENT_TIMESTAMP` is transaction time — and a sort with ties is
 * unstable across page loads (lib/api/link-order.ts has the write-up).
 */
export const CAMPAIGN_ORDER: Prisma.CampaignOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
]
export const HISTORY_ORDER: Prisma.ClaimLinkOrderByWithRelationInput[] = [
  { claimedAt: 'desc' },
  { id: 'desc' },
]

export function campaignListWhere(organizationId: string, query: CampaignListQuery): Prisma.CampaignWhereInput {
  return {
    organizationId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
  }
}

/**
 * Home's two tabs. Finished means nothing is left to do: every prize claimed or
 * returned, or a deadline that passed with no money still in the links. An
 * expired campaign with unclaimed money stays active, because its sender has
 * to act to get that money back.
 */
export function homeTabWhere(tab: HomeTab, now: Date): Prisma.CampaignWhereInput {
  const finished: Prisma.CampaignWhereInput = {
    OR: [
      { status: { in: ['RECLAIMED', 'CANCELLED'] } },
      { expiresAt: { lte: now }, links: { none: HOLDS_MONEY } },
      { links: { some: {}, none: { OR: [{ status: { in: ['PENDING', 'FAILED'] } }, HOLDS_MONEY] } } },
    ],
  }
  return tab === 'finished' ? finished : { NOT: finished }
}

/**
 * Claims and reclaims live on the link, not in a table of their own:
 * `claimedAt`, `claimedBy` and `claimTxHash` are the record. Ownership is
 * through the campaign relation, in the same clause.
 */
export function historyWhere(organizationId: string, query: HistoryQuery): Prisma.ClaimLinkWhereInput {
  // shortcut: today's offset for every date, an hour out across a daylight-saving change; send a zone name if that matters.
  const local = (date: Date) => new Date(date.getTime() + query.tz * 60_000)
  const claimedAt =
    query.from || query.to
      ? { ...(query.from ? { gte: local(query.from) } : {}), ...(query.to ? { lte: local(endOfDay(query.to)) } : {}) }
      : undefined
  return {
    campaign: { organizationId, ...(query.campaignId ? { id: query.campaignId } : {}) },
    status: { in: ['CLAIMED', 'RECLAIMED'] },
    ...(claimedAt ? { claimedAt } : {}),
  }
}

/** A `to` date means "through that day", not "up to its first millisecond". */
function endOfDay(date: Date): Date {
  const end = new Date(date)
  end.setUTCHours(23, 59, 59, 999)
  return end
}

export interface PartCount { claimed: number; total: number }

/**
 * Parts claimed per campaign, for campaigns with a split prize; an unsplit
 * prize beside one counts as one part.
 *
 * `$queryRaw`, justified: `groupBy` cannot group parts by their link's
 * campaign, and reading the rows is unbounded in the number of links. The ids
 * are bound parameters and come from the caller's organisation-scoped read.
 */
export async function partCounts(campaignIds: string[]): Promise<Map<string, PartCount>> {
  if (!campaignIds.length) return new Map()
  const rows = await prisma.$queryRaw<{ campaignId: string; claimed: bigint; total: bigint }[]>(Prisma.sql`
    SELECT l."campaignId" AS "campaignId",
           COUNT(*) FILTER (WHERE COALESCE(t."status", l."status") = 'CLAIMED') AS "claimed",
           COUNT(*) AS "total"
    FROM "ClaimLink" l
    LEFT JOIN "ClaimTranche" t ON t."linkId" = l."id"
    WHERE l."campaignId" IN (${Prisma.join(campaignIds)})
    GROUP BY l."campaignId"
    HAVING COUNT(t."id") > 0
  `)
  return new Map(rows.map((r) => [r.campaignId, { claimed: Number(r.claimed), total: Number(r.total) }]))
}

export interface CampaignListRow {
  id: string
  name: string
  network: string
  assetCode: string
  amountPerLink: string
  /** Per-link amounts differ (#73); `amountPerLink` is then the default, not the figure. */
  variableAmounts: boolean
  claimPolicy: string
  linkCount: number
  claimed: number
  /** Split prizes (D1): parts claimed, out of all parts. Null when no prize is split. */
  parts: PartCount | null
  status: string
  /** Nothing is left for the sender to do: see homeTabWhere. */
  finished: boolean
  /** Set when Kleym has stopped serving the links (#72); the status is unchanged. */
  suspendedAt: Date | null
  expiresAt: Date
  createdAt: Date
}

export async function listCampaigns(organizationId: string, query: CampaignListQuery, tab: HomeTab | null = null, now: Date = new Date()) {
  const where: Prisma.CampaignWhereInput = { AND: [campaignListWhere(organizationId, query), tab ? homeTabWhere(tab, now) : {}] }
  const [total, campaigns] = await Promise.all([
    prisma.campaign.count({ where }),
    prisma.campaign.findMany({
      where,
      orderBy: CAMPAIGN_ORDER,
      skip: (query.page - 1) * query.perPage,
      take: query.perPage,
      select: {
        id: true, name: true, network: true, assetCode: true, amountPerLink: true,
        linkCount: true, status: true, expiresAt: true, createdAt: true, suspendedAt: true, variableAmounts: true, claimPolicy: true,
        // A count, not the rows. Ten thousand links per campaign is supported.
        _count: { select: { links: { where: { status: 'CLAIMED' } } } },
      },
    }),
  ])

  const finished = tab
    ? new Set(tab === 'finished' ? campaigns.map((c) => c.id) : [])
    : new Set((await prisma.campaign.findMany({
        where: { AND: [{ organizationId, id: { in: campaigns.map((c) => c.id) } }, homeTabWhere('finished', now)] }, select: { id: true },
      })).map((c) => c.id))

  const parts = await partCounts(campaigns.map((c) => c.id))

  const rows: CampaignListRow[] = campaigns.map((c) => ({
    id: c.id,
    name: c.name,
    network: c.network,
    assetCode: c.assetCode,
    amountPerLink: serialiseAmount(c.amountPerLink),
    variableAmounts: c.variableAmounts,
    claimPolicy: c.claimPolicy,
    linkCount: c.linkCount,
    claimed: c._count.links,
    parts: parts.get(c.id) ?? null,
    status: c.status,
    finished: finished.has(c.id),
    suspendedAt: c.suspendedAt,
    expiresAt: c.expiresAt,
    createdAt: c.createdAt,
  }))
  return { rows, total, page: query.page, perPage: query.perPage }
}

export interface HistoryRow {
  linkId: string
  campaignId: string
  campaignName: string
  network: string
  /** The sender's name for this person, if they gave one. */
  label: string | null
  assetCode: string
  amount: string
  status: 'CLAIMED' | 'RECLAIMED'
  claimedAt: Date | null
  claimedBy: string | null
  claimTxHash: string | null
}

export async function claimHistory(organizationId: string, query: HistoryQuery) {
  const where = historyWhere(organizationId, query)
  const [total, links] = await Promise.all([
    prisma.claimLink.count({ where }),
    prisma.claimLink.findMany({
      where,
      orderBy: HISTORY_ORDER,
      skip: (query.page - 1) * query.perPage,
      take: query.perPage,
      select: {
        id: true, status: true, claimedAt: true, claimedBy: true, claimTxHash: true, amount: true, label: true,
        tranches: { select: { status: true, amount: true } },
        campaign: { select: { id: true, name: true, network: true, assetCode: true } },
      },
    }),
  ])

  const rows: HistoryRow[] = links.map((link) => ({
    linkId: link.id,
    campaignId: link.campaign.id,
    campaignName: link.campaign.name,
    network: link.campaign.network,
    label: link.label,
    assetCode: link.campaign.assetCode,
    // What THIS link moved (#73), not the campaign default: for a split prize, only its claimed parts.
    amount: serialiseAmount(valuedAmount(link)),
    status: link.status as 'CLAIMED' | 'RECLAIMED',
    claimedAt: link.claimedAt,
    claimedBy: link.claimedBy,
    claimTxHash: link.claimTxHash,
  }))
  return { rows, total, page: query.page, perPage: query.perPage }
}

/** For the history page's campaign filter: names only, the organisation's own. */
export function campaignNames(organizationId: string) {
  return prisma.campaign.findMany({
    where: { organizationId },
    orderBy: CAMPAIGN_ORDER,
    select: { id: true, name: true },
  })
}

export { explorerTxUrl } from '@/lib/stellar/explorer'
