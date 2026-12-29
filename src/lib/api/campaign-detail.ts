/**
 * What `/campaigns/[id]` and `/campaigns/[id]/links` read. SPEC.md §5.2.
 *
 * Bounded by construction. The detail page used to select every link of the
 * campaign with no `take` — ten thousand rows into one RSC payload at
 * `MAX_LINKS_PER_CAMPAIGN`, then four `filter` passes to count four of them.
 * This is the second time an unbounded read shipped and reading the code did
 * not catch it either time, so the loaders live here where a verify script
 * can drive them at full size and assert the row counts.
 *
 * Ownership is in every query (`owned()`, AGENT.md §5.4).
 */
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db/client'
import { owned } from './session-guard'
import { serialiseAmount } from './campaigns'
import { LINK_ORDER } from './link-order'
import { partCounts } from './campaign-list'
import { outstandingLinks } from './suspend'

/** Links the detail page previews before handing off to the full table. */
export const LINK_PREVIEW = 10

export const LINK_STATUSES = ['PENDING', 'ACTIVE', 'CLAIMED', 'EXPIRED', 'RECLAIMED', 'FAILED'] as const
export type LinkStatus = (typeof LINK_STATUSES)[number]

const blank = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const linksQuerySchema = z.object({
  status: blank(z.enum(LINK_STATUSES)),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(50),
})
export type LinksQuery = z.infer<typeof linksQuerySchema>

export type StatusCounts = Record<LinkStatus, number>

/**
 * One `groupBy` returning at most six rows, instead of loading every link to
 * count them — the same shape lib/api/admin.ts uses for its claimed count.
 */
export async function statusCounts(campaignId: string): Promise<StatusCounts> {
  const grouped = await prisma.claimLink.groupBy({
    by: ['status'],
    where: { campaignId },
    _count: { _all: true },
  })
  const counts = Object.fromEntries(LINK_STATUSES.map((s) => [s, 0])) as StatusCounts
  for (const row of grouped) counts[row.status] = row._count._all
  return counts
}

export const LINK_SELECT = {
  // Public half only: matches a row to the link its sender's backup key makes in the browser.
  ephemeralPublicKey: true,
  id: true, status: true, label: true, recipientPublicKey: true, reference: true, category: true, claimedBy: true, claimTxHash: true, claimedAt: true,
  // The deposit memo TX2 carried (#75): how an exchange credited the claimant. Beside the claimant, for a dispute.
  claimMemoType: true, claimMemo: true,
  // Vesting (D1): each part's amount, unlock and outcome, for the organizer's view of the link.
  tranches: { orderBy: { index: 'asc' }, select: { index: true, amount: true, unlockAt: true, expiresAt: true, status: true, claimTxHash: true, reclaimTxHash: true } },
  amount: true,
  suspendedAt: true,
} satisfies Prisma.ClaimLinkSelect

export function linksWhere(campaignId: string, status?: LinkStatus): Prisma.ClaimLinkWhereInput {
  return { campaignId, ...(status ? { status } : {}) }
}

/** One page of a campaign's links, in `LINK_ORDER` — the same order the preview uses. */
export async function linksPage(campaignId: string, query: LinksQuery) {
  const where = linksWhere(campaignId, query.status)
  const [total, links] = await Promise.all([
    prisma.claimLink.count({ where }),
    prisma.claimLink.findMany({
      where,
      orderBy: LINK_ORDER,
      skip: (query.page - 1) * query.perPage,
      take: query.perPage,
      select: LINK_SELECT,
    }),
  ])
  // An unnamed person is known by their place in the whole campaign, as in the links file, whatever the filter.
  const ids = query.status && links.some((link) => !link.label)
    ? (await prisma.claimLink.findMany({ where: { campaignId }, orderBy: LINK_ORDER, select: { id: true } })).map((link) => link.id)
    : null
  const first = (query.page - 1) * query.perPage + 1
  return {
    links: links.map((link, index) => ({ ...link, number: ids ? ids.indexOf(link.id) + 1 : first + index })),
    total, page: query.page, perPage: query.perPage,
  }
}

/**
 * Everything the detail page renders. `links` is the first `LINK_PREVIEW`
 * rows and nothing more; the counts come from `statusCounts`, not from them.
 */
export async function loadCampaignDetail(id: string, organizationId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: owned(id, organizationId),
    select: {
      id: true, userId: true, signedById: true, name: true, status: true, assetCode: true, amountPerLink: true, receiveAsAssets: true, variableAmounts: true, derivationIndex: true, keyFingerprint: true, claimPolicy: true, allowExchangeDeposit: true, emailReceipts: true,
      csvExportedAt: true, templateRun: { select: { status: true } },
      linkCount: true, expiresAt: true, senderPublicKey: true, network: true, fundingMode: true,
      renewalOfId: true, renewalBudget: true, renewal: { select: { id: true, status: true } },
      screeningDecision: true, screeningReason: true, screenedAt: true,
      suspendedAt: true, reclaimDueAt: true,
      links: { orderBy: LINK_ORDER, take: LINK_PREVIEW, select: LINK_SELECT },
      reclaims: {
        orderBy: { submittedAt: 'desc' },
        select: { transactionHash: true, amount: true, balanceCount: true, submittedAt: true },
      },
    },
  })
  if (!campaign) return null

  const [counts, outstandingLinksRow, suspendedLinks, inFlight, unpaid, parts] = await Promise.all([
    statusCounts(campaign.id),
    /*
     * What the outstanding links are worth, in the campaign's asset — the SUM
     * of each link's own amount (#73), not count × default. The database's
     * view, like the counts: the ledger decides what a reclaim actually returns.
     */
    outstandingLinks(campaign.id),
    // Per-link suspensions (#72) still live: one integer, not the rows.
    prisma.claimLink.count({ where: { campaignId: campaign.id, suspendedAt: { not: null }, status: 'ACTIVE' } }),
    /*
     * Claims that landed TX1 and never TX2 (SPEC.md §7.3): after suspension
     * Kleym will not build TX2 for them, so each one is the §12 "abandoned
     * claim strands sponsor reserves" case, deterministically. The operator
     * should see that number before and after they act.
     */
    prisma.strandedAccount.count({ where: { campaignId: campaign.id, link: { status: 'ACTIVE' } } }),
    // What Finish paying will ask the wallet for: links whose payment never confirmed.
    prisma.claimLink.aggregate({ where: { campaignId: campaign.id, status: { in: ['PENDING', 'FAILED'] } }, _sum: { amount: true } }),
    partCounts([campaign.id]),
  ])
  return {
    campaign,
    counts,
    parts: parts.get(campaign.id) ?? null,
    outstanding: outstandingLinksRow.count,
    outstandingAmount: outstandingLinksRow.amount,
    unpaidAmount: serialiseAmount(unpaid._sum.amount ?? 0),
    suspendedLinks,
    inFlight,
    // Answered once, here, rather than by reading the clock during render.
    expired: campaign.expiresAt.getTime() <= Date.now(),
  }
}

/** The campaign header the links table needs, ownership-scoped. */
export async function loadCampaignHeader(id: string, organizationId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: owned(id, organizationId),
    select: { id: true, name: true, network: true, assetCode: true, amountPerLink: true, linkCount: true, expiresAt: true, suspendedAt: true, status: true, variableAmounts: true, derivationIndex: true, keyFingerprint: true, claimPolicy: true },
  })
  if (!campaign) return null
  // Answered here, not during render — the same reason loadCampaignDetail gives.
  return { ...campaign, expired: campaign.expiresAt.getTime() <= Date.now() }
}
