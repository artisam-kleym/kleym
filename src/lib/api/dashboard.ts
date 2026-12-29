/**
 * The sender dashboard's figures. SPEC.md §5.2, issue #42.
 *
 * Every number here is an AGGREGATE — a `count`, a `groupBy`, or one SUM in
 * SQL — scoped to the signed-in user's organisation in the query. The dashboard is the
 * post-login landing page, so it is the first thing a 10,000-link campaign
 * would slow down; nothing here loads a link row, and nothing here reads
 * Horizon.
 *
 * Money is `Decimal` and leaves as `.toFixed()`, never `.toString()` —
 * `Decimal.toString()` renders one stroop as `1e-7`, and this is a page a
 * person reads a total off (AGENT.md §4.1).
 */
import Decimal from 'decimal.js'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db/client'
import type { HomeTab } from '@/lib/campaign/plain-words'
import { homeTabWhere, listCampaigns } from './campaign-list'

export interface DistributedRow {
  /**
   * An asset is (network, code, issuer) — not the code alone. Test USDC and
   * live USDC are different money, and two issuers with one code are two
   * assets on Stellar; folding either together is the "larger number under
   * *distributed*" this module refuses to show.
   */
  network: string
  assetCode: string
  assetIssuer: string | null
  /** Sum of each CLAIMED link's own `amount` (#73), or of its claimed parts when split, as a fixed-point string. */
  amount: string
  claimed: number
}

/**
 * Total distributed = CLAIMED value, by asset. Not `linkCount × amountPerLink`:
 * created value is not distributed value, and the larger number on a page
 * headed "distributed" is what a finance user stops trusting the product over.
 *
 * `$queryRaw`, justified: this is a SUM of each LINK's own amount (#73 — the
 * campaign figure is only the default) over a filtered join, grouped by the
 * campaign's asset. Prisma's `groupBy` cannot group by a relation's columns,
 * and the alternative — loading one row per link and summing in JS — is
 * unbounded in the number of links. The query is a tagged template, so
 * `organizationId` is a bound parameter.
 */
export async function distributedByAsset(organizationId: string): Promise<DistributedRow[]> {
  const rows = await prisma.$queryRaw<
    { network: string; assetCode: string; assetIssuer: string | null; amount: Prisma.Decimal | string | null; claimed: bigint }[]
  >(
    Prisma.sql`
      SELECT c."network" AS "network",
             c."assetCode" AS "assetCode",
             c."assetIssuer" AS "assetIssuer",
             SUM(COALESCE(t."amount", l."amount")) AS "amount",
             COUNT(DISTINCT l."id") AS "claimed"
      FROM "ClaimLink" l
      JOIN "Campaign" c ON c."id" = l."campaignId"
      LEFT JOIN "ClaimTranche" t ON t."linkId" = l."id"
      WHERE c."organizationId" = ${organizationId} AND COALESCE(t."status", l."status") = 'CLAIMED'
      GROUP BY c."network", c."assetCode", c."assetIssuer"
      ORDER BY c."assetCode" ASC, c."network" DESC, c."assetIssuer" ASC NULLS FIRST
    `,
  )
  return rows.map((row) => ({
    network: row.network,
    assetCode: row.assetCode,
    assetIssuer: row.assetIssuer,
    amount: new Decimal(String(row.amount ?? 0)).toFixed(),
    claimed: Number(row.claimed),
  }))
}

/** Links with money in them that somebody can still claim. */
export function outstandingCount(organizationId: string, now: Date = new Date()): Promise<number> {
  return prisma.claimLink.count({
    where: { campaign: { organizationId, expiresAt: { gt: now } }, status: 'ACTIVE',
      OR: [{ balanceId: { not: null } }, { tranches: { some: { status: 'ACTIVE' } } }] },
  })
}

export const HOME_PAGE_SIZE = 10

export async function loadDashboard(organizationId: string, tab: HomeTab = 'active', page = 1, now: Date = new Date()) {
  const [distributed, outstanding, campaigns, otherTotal] = await Promise.all([
    distributedByAsset(organizationId),
    outstandingCount(organizationId, now),
    listCampaigns(organizationId, { page, perPage: HOME_PAGE_SIZE }, tab, now),
    prisma.campaign.count({ where: { organizationId, AND: homeTabWhere(tab === 'active' ? 'finished' : 'active', now) } }),
  ])
  const totals: Record<HomeTab, number> = tab === 'active'
    ? { active: campaigns.total, finished: otherTotal }
    : { active: otherTotal, finished: campaigns.total }
  return { distributed, outstanding, campaigns, totals, now }
}

/**
 * How to label one distributed row so two rows are never the same string:
 * the network when more than one is present, the issuer (shortened) when
 * one code has more than one issuer.
 */
export function distributedLabel(row: DistributedRow, all: DistributedRow[]): string {
  const parts = [row.assetCode]
  if (new Set(all.map((r) => r.network)).size > 1) parts.push(row.network)
  const issuers = new Set(all.filter((r) => r.assetCode === row.assetCode && r.network === row.network).map((r) => r.assetIssuer))
  if (issuers.size > 1 && row.assetIssuer) parts.push(`${row.assetIssuer.slice(0, 4)}…${row.assetIssuer.slice(-4)}`)
  return parts.join(' · ')
}
