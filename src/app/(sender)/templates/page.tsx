import Link from 'next/link'
import { EmptyState } from '@/components/list/filters'
import { PageTop } from '@/components/list/page-top'
import { LocalTime, StateBadge } from '@/components/ui'
import { pageScope } from '@/lib/api/session-guard'
import { listTemplates } from '@/lib/api/templates'
import { ScheduleText } from './schedule'

export const dynamic = 'force-dynamic'

/**
 * /templates — campaign templates and their schedules (#82). A schedule
 * PREPARES a run — a draft with the terms and recipients — and a person
 * still makes the links and pays. Said on the page.
 */
export default async function TemplatesPage() {
  const { org } = await pageScope()
  const templates = await listTemplates(org.id)

  return (
    <div className="flex flex-col gap-lg">
      <PageTop back={{ href: '/dashboard', label: 'campaigns' }} title="Templates">
        Save a campaign once, then send it again without typing everything. A template never pays by itself.
      </PageTop>

      {templates.length === 0 ? (
        <EmptyState>No templates yet. Open a campaign, press More, then Save as template.</EmptyState>
      ) : (
        <ul className="flex flex-col gap-md" data-testid="template-list">
          {templates.map((t) => {
            const terms = t.terms as { assetCode?: string; amountPerLink?: string }
            return (
              <li key={t.id}>
                <Link href={`/templates/${t.id}`} className="solid-card grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md px-lg py-[20px] hover:border-primary">
                  <span className="min-w-0">
                    <span className="block break-words text-body-lg font-semibold text-on-surface">{t.name}</span>
                    <span className="mt-xs block text-label-md text-on-surface-variant">{terms.amountPerLink} {terms.assetCode} each</span>
                    <span className="mt-xs block text-label-md text-on-surface-variant">
                      <ScheduleText cadence={t.cadence} runHour={t.runHour} />
                      {t.enabled && t.nextRunAt && <>. Next: <LocalTime iso={t.nextRunAt.toISOString()} /></>}
                    </span>
                  </span>
                  {t.cadence && <StateBadge label={t.enabled ? 'Scheduled' : 'Paused'} tone={t.enabled ? 'done' : 'quiet'} />}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
