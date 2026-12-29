import Link from 'next/link'
import { ClaimedBar, LocalTime, StateBadge } from '@/components/ui'
import type { CampaignListRow } from '@/lib/api/campaign-list'
import { campaignState, claimProgress, prizeSummary } from '@/lib/campaign/plain-words'

/** Campaigns as cards, on Home and in search. */
export function CampaignRows({ rows, now }: { rows: CampaignListRow[]; now: Date }) {
  return (
    <ul className="flex flex-col gap-md" data-testid="campaign-list">
      {rows.map((row) => (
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
              <ClaimedBar claimed={claimProgress(row).claimed} total={claimProgress(row).total} />
              <span className="mt-[6px] block text-label-md text-on-surface-variant">{claimProgress(row).label}</span>
            </span>
            <span className="order-4 col-span-2 text-label-md text-on-surface-variant md:order-none md:col-span-1">
              {row.expiresAt <= now ? 'Ended' : 'Ends'} <LocalTime iso={row.expiresAt.toISOString()} />
            </span>
            <span className="justify-self-end"><StateBadge {...campaignState(row, now)} /></span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
