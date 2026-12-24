import Link from 'next/link'
import { EmptyState, FilterBar, FilterField, FilterInput, FilterSelect, Pagination, firstValues } from '@/components/list/filters'
import { PageTop } from '@/components/list/page-top'
import { TimezoneField } from '@/components/list/timezone-field'
import { LocalTime, StateBadge, StellarAddress } from '@/components/ui'
import { campaignNames, claimHistory, explorerTxUrl, historyQuerySchema, parseFilters } from '@/lib/api/campaign-list'
import { pageScope } from '@/lib/api/session-guard'

export const dynamic = 'force-dynamic'

const LINK = 'text-primary underline underline-offset-4'

/**
 * /history — SPEC.md §5.2: claim activity across campaigns, newest first.
 *
 * Not a table of its own. A claim or a reclaim is recorded on the link
 * (`claimedAt`, `claimedBy`, `claimTxHash`), and this reads those through the
 * campaign's owner in one clause.
 */
export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org } = await pageScope()
  const raw = firstValues(await searchParams)
  // A malformed field is not an error page; that field falls back, the rest hold.
  const query = parseFilters(historyQuerySchema, raw)

  const [{ rows, total, page, perPage }, campaigns] = await Promise.all([
    claimHistory(org.id, query),
    campaignNames(org.id),
  ])
  const filtered = query.campaignId || query.from || query.to

  return (
    <div className="flex flex-col gap-lg">
      <PageTop back={{ href: '/dashboard', label: 'campaigns' }} title="Claim history">
        Every prize that was claimed or came back to you, newest first.
      </PageTop>

      <FilterBar action="/history">
        <TimezoneField />
        <FilterField label="Campaign" name="campaignId">
          <FilterSelect
            name="campaignId"
            defaultValue={query.campaignId}
            blank="All campaigns"
            options={campaigns.map((c) => ({ value: c.id, label: c.name }))}
          />
        </FilterField>
        <FilterField label="From" name="from">
          <FilterInput name="from" type="date" defaultValue={raw.from} />
        </FilterField>
        <FilterField label="To" name="to">
          <FilterInput name="to" type="date" defaultValue={raw.to} />
        </FilterField>
      </FilterBar>

      {rows.length === 0 ? (
        <EmptyState>
          {filtered ? <>Nothing matches. <Link href="/history" className={LINK}>Show everything</Link></> : 'Nothing has been claimed yet.'}
        </EmptyState>
      ) : (
        <>
          <ul className="solid-card" data-testid="history-list">
            {rows.map((row) => (
              <li key={row.linkId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-xs border-b border-outline-variant px-lg py-md last:border-b-0 lg:grid-cols-[minmax(0,1.6fr)_150px_120px_170px_130px]">
                <span className="min-w-0">
                  <span className="block break-words font-semibold text-on-surface">{row.label ?? 'Someone'}</span>
                  <Link href={`/campaigns/${row.campaignId}`} className={`break-words text-label-md ${LINK}`}>{row.campaignName}</Link>
                </span>
                <span className="break-all text-right text-on-surface lg:text-left">{row.amount} {row.assetCode}</span>
                <span><StateBadge {...(row.status === 'CLAIMED' ? { label: 'Claimed', tone: 'done' as const } : { label: 'Returned', tone: 'quiet' as const })} /></span>
                <span className="text-right text-label-md text-on-surface-variant lg:text-left">{row.claimedAt && <LocalTime iso={row.claimedAt.toISOString()} />}</span>
                <span className="col-span-2 flex flex-wrap items-center justify-between gap-x-md text-label-md lg:col-span-1 lg:flex-col lg:items-end">
                  {row.claimedBy && row.status === 'CLAIMED' && <span><span className="sr-only">Claimed by </span><StellarAddress value={row.claimedBy} /></span>}
                  {row.claimTxHash && (
                    <a href={explorerTxUrl(row.network, row.claimTxHash)} target="_blank" rel="noreferrer noopener" className={`inline-flex min-h-11 items-center ${LINK}`}>See payment</a>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {total > perPage && (
            <Pagination page={page} perPage={perPage} total={total} basePath="/history"
              params={{ campaignId: query.campaignId, from: raw.from, to: raw.to, tz: raw.tz, perPage: raw.perPage }} />
          )}
        </>
      )}
    </div>
  )
}
