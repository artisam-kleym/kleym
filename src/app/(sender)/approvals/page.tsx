import Link from 'next/link'
import { EmptyState } from '@/components/list/filters'
import { PageTop } from '@/components/list/page-top'
import { LocalTime, StateBadge } from '@/components/ui'
import { approvalQueue } from '@/lib/api/approvals'
import { pageScope, roleAtLeast } from '@/lib/api/session-guard'

export const dynamic = 'force-dynamic'

/**
 * `/approvals` — campaigns in this organisation waiting on a second person.
 * Every member can see the queue; deciding happens on the campaign page,
 * where the terms are.
 */
export default async function ApprovalsPage() {
  const { user, org } = await pageScope()
  const queue = await approvalQueue(org.id)
  const approver = roleAtLeast(org.role, 'APPROVER')

  return (
    <div className="flex flex-col gap-lg">
      <PageTop back={{ href: '/dashboard', label: 'campaigns' }} title="Approvals">
        {org.approvalThreshold === null
          ? <>Approvals are off, so campaigns can be paid without a second person checking them. {org.role === 'OWNER' ? <Link href="/settings" className="text-primary underline underline-offset-4">Turn them on in Settings</Link> : 'An owner can turn them on in Settings.'}</>
          : `Campaigns worth ${org.approvalThreshold} or more need ${org.approvalsRequired === 1 ? 'a yes from someone else' : `a yes from ${org.approvalsRequired} other people`} before they can be paid.`}
      </PageTop>

      {queue.length === 0 ? (
        <EmptyState>Nothing is waiting for approval.</EmptyState>
      ) : (
        <ul className="flex flex-col gap-md" data-testid="approval-list">
          {queue.map((row) => (
            <li key={row.id}>
              <Link href={`/campaigns/${row.id}`} className="solid-card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md px-lg py-[20px] hover:border-primary">
                <span className="min-w-0">
                  <span className="block break-words text-body-lg font-semibold text-on-surface">{row.name}</span>
                  <span className="mt-xs block text-label-md text-on-surface-variant">
                    {row.value} {row.assetCode} in total, made by {row.creatorId === user.id ? 'you' : row.creator} on <LocalTime iso={row.createdAt.toISOString()} />
                  </span>
                  <span className="mt-xs block text-label-md text-on-surface-variant">
                    {row.status.granted} of {row.status.needed} approved{row.status.rejected.length > 0 && ', and someone said no'}
                  </span>
                </span>
                {row.creatorId === user.id || !approver
                  ? <StateBadge label="Waiting for others" tone="quiet" />
                  : <StateBadge label="Needs your check" tone="waiting" />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
