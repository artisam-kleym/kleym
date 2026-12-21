import { clsx } from 'clsx'
import Link from 'next/link'
import { ClaimedBar, LocalTime, StateBadge } from '@/components/ui'
import { EmptyState, Pagination, firstValues, formatDate } from '@/components/list/filters'
import { approvalQueue } from '@/lib/api/approvals'
import { distributedLabel, loadDashboard } from '@/lib/api/dashboard'
import { pageScope } from '@/lib/api/session-guard'
import { pendingRuns } from '@/lib/api/templates'
import { campaignState, prizeSummary, type HomeTab } from '@/lib/campaign/plain-words'
import { env } from '@/lib/config/env'

export const dynamic = 'force-dynamic'

const LINK = 'inline-flex min-h-11 items-center text-primary underline underline-offset-4'

/**
 * Home: the organizer's campaigns and one button. SPEC.md §5.2.
 *
 * Every figure is an aggregate scoped to the organisation (lib/api/dashboard.ts),
 * with no link row loaded and no Horizon read.
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { org } = await pageScope()
  const raw = firstValues(await searchParams)
  const tab: HomeTab = raw.tab === 'finished' ? 'finished' : 'active'
  const page = /^[1-9]\d{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1
  const [{ distributed, outstanding, campaigns, totals, now }, prepared, approvals] = await Promise.all([
    loadDashboard(org.id, tab, page), pendingRuns(org.id), approvalQueue(org.id),
  ])
  // Amounts of different assets cannot be added up, and a long list of them is not a summary.
  const sent = distributed.length > 2
    ? `${distributed.reduce((n, row) => n + row.claimed, 0)} prizes`
    : distributed.map((row) => `${row.amount} ${distributedLabel(row, distributed)}`).join(' and ')
  const none = totals.active + totals.finished === 0

  return (
    <div className="flex flex-col gap-lg">
      <div className="flex flex-wrap items-end justify-between gap-md">
        <div>
          <h1 className="text-headline-lg font-bold text-primary">Your prize campaigns</h1>
          <p className="mt-sm text-on-surface-variant">
            {none
              ? 'Send prizes to people with a link. They do not need a wallet address first.'
              : `${sent ? `${sent} claimed so far.` : 'Nothing claimed yet.'} ${outstanding === 0 ? 'No links are waiting to be claimed.' : outstanding === 1 ? '1 link is still waiting to be claimed.' : `${outstanding} links are still waiting to be claimed.`}`}
          </p>
        </div>
        <Link href="/campaigns/new" className="product-create-link">Send prizes</Link>
      </div>

      {approvals.length > 0 && (
        <p className="solid-card p-md text-on-surface">
          {approvals.length === 1 ? '1 campaign needs' : `${approvals.length} campaigns need`} an approval before it can be paid.{' '}
          <Link href="/approvals" className={LINK}>See approvals</Link>
        </p>
      )}

      {prepared.length > 0 && (
        // Prepared template runs (#82): drafts a schedule made, waiting for a person to generate keys and sign.
        <section aria-labelledby="prepared-heading" className="solid-card p-md" data-testid="prepared-runs">
          <h2 id="prepared-heading" className="text-body-md font-bold text-on-surface">Ready for you to pay</h2>
          <p className="mt-xs text-on-surface-variant">Prepared from your templates. No money has moved.</p>
          <ul className="mt-sm">
            {prepared.map((run) => (
              <li key={run.id}>
                <Link href={`/campaigns/new?draft=${run.campaign.id}`} className={LINK}>{run.campaign.name}</Link>{' '}
                <span className="text-on-surface-variant">
                  {prizeSummary({ ...run.campaign, amountPerLink: run.campaign.amountPerLink.toFixed(), variableAmounts: false })}, for {formatDate(run.scheduledFor)} UTC
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {none ? (
        <EmptyState>No campaigns yet. Press Send prizes to make your first one.</EmptyState>
      ) : (
        <>
          <nav aria-label="Campaigns" className="flex gap-xs border-b border-outline-variant">
            {(['active', 'finished'] as const).map((name) => (
              <Link key={name} href={name === 'active' ? '/dashboard' : '/dashboard?tab=finished'} aria-current={tab === name ? 'page' : undefined}
                className={clsx('-mb-px flex min-h-11 items-center border-b-[3px] px-md', tab === name ? 'border-primary font-semibold text-primary' : 'border-transparent text-on-surface-variant hover:text-primary')}>
                {name === 'active' ? 'Active' : 'Finished'} ({totals[name]})
              </Link>
            ))}
          </nav>

          {campaigns.rows.length === 0 ? (
            <EmptyState>{tab === 'active' ? 'Nothing is active right now.' : 'Nothing has finished yet.'}</EmptyState>
          ) : (
            <ul className="flex flex-col gap-md" data-testid="campaign-list">
              {campaigns.rows.map((row) => {
                const state = campaignState(row, tab, now)
                return (
                  <li key={row.id}>
                    <Link href={`/campaigns/${row.id}`}
                      className="solid-card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md px-lg py-[20px] hover:border-primary md:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1.2fr)_160px] md:gap-lg">
                      <span className="min-w-0">
                        <span className="block break-words text-body-lg font-semibold text-on-surface">{row.name}</span>
                        <span className="mt-xs block text-label-md text-on-surface-variant">
                          {prizeSummary(row)}{row.claimPolicy === 'CODE' && ', needs a code'}
                        </span>
                      </span>
                      <span className="order-3 col-span-2 md:order-none md:col-span-1">
                        <ClaimedBar claimed={row.claimed} total={row.linkCount} />
                        <span className="mt-[6px] block text-label-md text-on-surface-variant">{row.claimed} of {row.linkCount} claimed</span>
                      </span>
                      <span className="order-4 col-span-2 text-label-md text-on-surface-variant md:order-none md:col-span-1">
                        {row.expiresAt <= now ? 'Ended' : 'Ends'} <LocalTime iso={row.expiresAt.toISOString()} />
                      </span>
                      <span className="justify-self-end"><StateBadge {...state} /></span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
          {campaigns.total > campaigns.perPage && (
            <Pagination page={campaigns.page} perPage={campaigns.perPage} total={campaigns.total} params={{ tab: tab === 'finished' ? tab : undefined }} basePath="/dashboard" />
          )}
        </>
      )}

      <p className="flex flex-wrap items-center gap-x-lg text-label-md text-on-surface-variant">
        <a href={env.MARKETING_SITE_URL ? `${env.MARKETING_SITE_URL}/#how-it-works` : '/?about=1#how-it-works'} className={LINK}>How Kleym works</a>
        {!none && <Link href="/campaigns" className={LINK}>Search campaigns</Link>}
        {!none && <Link href="/history" className={LINK}>Claim history</Link>}
        <Link href="/templates" className={LINK}>Templates</Link>
      </p>
    </div>
  )
}
