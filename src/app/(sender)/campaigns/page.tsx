import Link from 'next/link'
import { CampaignRows } from '@/components/list/campaign-rows'
import { EmptyState, FilterBar, FilterField, FilterInput, FilterSelect, Pagination, firstValues } from '@/components/list/filters'
import { PageTop } from '@/components/list/page-top'
import { campaignListQuerySchema, listCampaigns, parseFilters } from '@/lib/api/campaign-list'
import { pageScope } from '@/lib/api/session-guard'

export const dynamic = 'force-dynamic'

/**
 * /campaigns — SPEC.md §5.2: every campaign, with search.
 *
 * A server component reading through the ownership scope. The signed-in
 * user's id is in the query's `where`, so another user's campaign is not a
 * row here whatever id someone types into the address bar.
 */
export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org } = await pageScope()
  const raw = firstValues(await searchParams)
  // A malformed field is not an error page; that field falls back, the rest hold.
  const query = parseFilters(campaignListQuerySchema, raw)
  const show = raw.show === 'active' || raw.show === 'finished' ? raw.show : null
  const now = new Date()
  const { rows, total, page, perPage } = await listCampaigns(org.id, { ...query, status: undefined }, show, now)

  return (
    <div className="flex flex-col gap-lg">
      <PageTop back={{ href: '/dashboard', label: 'campaigns' }} title="Search campaigns" />

      <FilterBar action="/campaigns" submit="Search">
        <FilterField label="Campaign name" name="q">
          <FilterInput name="q" defaultValue={query.q} />
        </FilterField>
        <FilterField label="Show" name="show">
          <FilterSelect name="show" defaultValue={show ?? undefined} blank="All campaigns"
            options={[{ value: 'active', label: 'Active' }, { value: 'finished', label: 'Finished' }]} />
        </FilterField>
      </FilterBar>

      {rows.length === 0 ? (
        <EmptyState>
          {query.q || show
            ? <>No campaign matches. <Link href="/campaigns" className="text-primary underline underline-offset-4">Show all campaigns</Link></>
            : 'No campaigns yet. Press Send prizes to make your first one.'}
        </EmptyState>
      ) : (
        <>
          <CampaignRows rows={rows} now={now} />
          {total > perPage && <Pagination page={page} perPage={perPage} total={total} params={{ q: query.q, show: show ?? undefined, perPage: raw.perPage }} basePath="/campaigns" />}
        </>
      )}
    </div>
  )
}
