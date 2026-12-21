import Link from 'next/link'
import { notFound } from 'next/navigation'
import { pageScope } from '@/lib/api/session-guard'
import { LocalTime } from '@/components/ui'
import { prizeSummary } from '@/lib/campaign/plain-words'
import {
  EmptyState, FilterBar, FilterField, FilterSelect, Pagination, firstValues,
} from '@/components/list/filters'
import { LINK_STATUSES, linksPage, linksQuerySchema, loadCampaignHeader } from '@/lib/api/campaign-detail'
import { roleAtLeast } from '@/lib/api/session-guard'
import { env } from '@/lib/config/env'
import { DownloadLinks, LinksAccess } from '../links-access'
import { PeopleList } from '../people-list'

export const dynamic = 'force-dynamic'

const WORDS: Record<(typeof LINK_STATUSES)[number], string> = {
  PENDING: 'Not paid yet', ACTIVE: 'Waiting', CLAIMED: 'Claimed', EXPIRED: 'Expired', RECLAIMED: 'Returned', FAILED: 'Payment failed',
}

/**
 * `/campaigns/[id]/links` — the full link table SPEC.md §5.2 specifies.
 *
 * Paginated and filterable by status, in `LINK_ORDER` — the same order as the
 * preview on the detail page, so the first page here IS the preview there.
 * Ownership is in the campaign query; the links query is scoped to that id.
 */
export default async function CampaignLinksPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org } = await pageScope()
  const { id } = await params
  const campaign = await loadCampaignHeader(id, org.id)
  if (!campaign) notFound()
  // Per-link suspension (#72) is open while the campaign is live and not
  // suspended as a whole; the whole-campaign action lives on the detail page.
  const canSuspend =
    roleAtLeast(org.role, 'OPERATOR') && !campaign.suspendedAt && !campaign.expired &&
    ['ACTIVE', 'PARTIAL', 'CREATING'].includes(campaign.status)

  const raw = firstValues(await searchParams)
  const parsed = linksQuerySchema.safeParse(raw)
  const query = parsed.success ? parsed.data : linksQuerySchema.parse({})
  const { links, total, page, perPage } = await linksPage(campaign.id, query)
  const basePath = `/campaigns/${campaign.id}/links`

  const access = roleAtLeast(org.role, 'OPERATOR') && campaign.derivationIndex !== null ? {
    id: campaign.id,
    name: campaign.name,
    linkCount: campaign.linkCount,
    derivationIndex: campaign.derivationIndex,
    keyFingerprint: campaign.keyFingerprint,
    withCodes: campaign.claimPolicy === 'CODE',
    amountPerLink: campaign.amountPerLink.toFixed(),
    assetCode: campaign.assetCode,
    appUrl: env.APP_URL,
  } : null

  return (
    <div className="campaign-detail">
      <Link href={`/campaigns/${campaign.id}`} className="inline-flex min-h-11 items-center text-label-md text-primary hover:underline">
        Back to {campaign.name}
      </Link>
      <LinksAccess campaign={access} header={(
        <div className="flex flex-wrap items-start justify-between gap-md">
          <h1 className="text-headline-lg font-bold text-primary">Everyone in this campaign</h1>
          <DownloadLinks />
        </div>
      )}>
      <p className="mb-lg mt-xs text-body-md text-on-surface-variant">
        {prizeSummary({ ...campaign, amountPerLink: campaign.amountPerLink.toFixed() })}.
        {campaign.suspendedAt && (
          <> These links are turned off. Kleym does not open these links, but someone who has one can still claim directly on Stellar until <LocalTime iso={campaign.expiresAt.toISOString()} />.</>
        )}
      </p>

      <FilterBar action={basePath}>
        <FilterField label="Status" name="status">
          <FilterSelect
            name="status"
            defaultValue={query.status}
            blank="Everyone"
            options={LINK_STATUSES.map((s) => ({ value: s, label: WORDS[s] }))}
          />
        </FilterField>
      </FilterBar>

      {links.length === 0 ? (
        <EmptyState>{query.status ? 'Nobody matches.' : 'No links yet.'}</EmptyState>
      ) : (
        <div className="mt-lg flex flex-col gap-md">
          <div className="solid-card overflow-hidden">
            <PeopleList full campaign={campaign} links={links} canTurnOff={canSuspend} startAt={(page - 1) * perPage} />
          </div>
          {total > perPage && <Pagination
            page={page} perPage={perPage} total={total}
            params={{ status: query.status, perPage: raw.perPage }} basePath={basePath}
          />}
        </div>
      )}
      </LinksAccess>
    </div>
  )
}
