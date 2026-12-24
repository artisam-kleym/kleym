import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageTop } from '@/components/list/page-top'
import { LocalTime, StateBadge } from '@/components/ui'
import { pageScope, roleAtLeast } from '@/lib/api/session-guard'
import { loadTemplate, runHistory } from '@/lib/api/templates'
import { claimRule, type Tone } from '@/lib/campaign/plain-words'
import { TemplateActions, TemplateEditor } from '../actions'
import { ScheduleText } from '../schedule'

export const dynamic = 'force-dynamic'

const RUN: Record<string, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Ready to pay', tone: 'waiting' }, CREATING: { label: 'Not finished', tone: 'waiting' }, PARTIAL: { label: 'Not finished', tone: 'waiting' },
  ACTIVE: { label: 'Paid', tone: 'done' }, EXPIRED: { label: 'Ended', tone: 'quiet' }, RECLAIMED: { label: 'Money returned', tone: 'quiet' }, CANCELLED: { label: 'Cancelled', tone: 'quiet' },
}

/** /templates/[id] — one template: its terms, people, schedule, and every campaign it produced (#82). */
export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { org } = await pageScope()
  const { id } = await params
  const template = await loadTemplate(id, org.id)
  if (!template) notFound()
  const runs = await runHistory(template.id, org.id)
  const terms = template.terms as Record<string, unknown>
  const sender = String(terms.senderPublicKey)
  const days = Number(terms.expiryDays)

  return (
    <div className="flex flex-col gap-lg">
      <PageTop back={{ href: '/templates', label: 'templates' }} title={template.name}>
        <p data-testid="template-terms">
          {String(terms.amountPerLink)} {String(terms.assetCode)} each. Links work for {days} {days === 1 ? 'day' : 'days'}. {claimRule(String(terms.claimPolicy ?? 'open').toUpperCase())}
        </p>
        <p className="mt-xs text-label-md">
          Paid from wallet {sender.slice(0, 4)}…{sender.slice(-4)}. <ScheduleText cadence={template.cadence} runHour={template.runHour} />{template.cadence && !template.enabled && ' (paused)'}.
        </p>
      </PageTop>

      {roleAtLeast(org.role, 'OPERATOR') && (
        <>
          <TemplateActions id={template.id} enabled={template.enabled} scheduled={template.cadence !== null} />
          <TemplateEditor id={template.id} recipientsCsv={template.recipientsCsv} cadence={template.cadence} runHour={template.runHour} walletBound={terms.claimPolicy === 'wallet'} />
        </>
      )}

      <section aria-labelledby="runs-heading">
        <h2 id="runs-heading" className="text-headline-sm text-on-surface">Campaigns made from this template</h2>
        {runs.length === 0 ? (
          <p className="mt-sm text-on-surface-variant">None yet.</p>
        ) : (
          <ul className="solid-card mt-md">
            {runs.map((r) => {
              const state = r.campaign ? (RUN[r.campaign.status] ?? RUN.DRAFT!) : { label: 'Not prepared', tone: 'waiting' as const }
              return (
                <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md border-b border-outline-variant px-lg py-md last:border-b-0">
                  <span className="min-w-0">
                    {r.campaign ? (
                      <Link href={r.campaign.status === 'DRAFT' ? `/campaigns/new?draft=${r.campaign.id}` : `/campaigns/${r.campaign.id}`} className="break-words font-semibold text-primary underline underline-offset-4">{r.campaign.name}</Link>
                    ) : (
                      // A run that prepared nothing: the schedule moved on, and this is why (#82).
                      <span className="text-error" data-testid="run-failed">{r.failure ?? 'The reason was not recorded.'}</span>
                    )}
                    <span className="mt-xs block text-label-md text-on-surface-variant">
                      {r.campaign && `${r.campaign.total} ${r.campaign.assetCode}, ${r.campaign.claimed} of ${r.campaign.linkCount} claimed. `}
                      {r.kind === 'SCHEDULED' ? 'Scheduled for' : 'Made'} <LocalTime iso={r.scheduledFor.toISOString()} />
                    </span>
                  </span>
                  <StateBadge {...state} />
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
