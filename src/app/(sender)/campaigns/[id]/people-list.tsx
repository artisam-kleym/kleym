import { clsx } from 'clsx'
import { LocalTime, StateBadge, StellarAddress } from '@/components/ui'
import type { loadCampaignDetail } from '@/lib/api/campaign-detail'
import { linkState } from '@/lib/campaign/plain-words'
import { trancheState } from '@/lib/campaign/tranches'
import { explorerTxUrl } from '@/lib/stellar/explorer'
import { CopyLink } from './links-access'
import { SuspendLinkButton } from './links/suspend-link-button'

type Link = NonNullable<Awaited<ReturnType<typeof loadCampaignDetail>>>['campaign']['links'][number]

const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-sm px-lg'
// The header and each row are separate grids, so the last column needs a fixed width to line up.
const COLUMNS = {
  short: 'lg:grid-cols-[minmax(0,1fr)_170px_140px_130px_120px]',
  code: 'lg:grid-cols-[minmax(0,1fr)_170px_140px_130px_220px]',
  full: 'lg:grid-cols-[minmax(0,1fr)_150px_130px_170px_300px]',
}
const TEXT_LINK = 'inline-flex min-h-11 items-center text-label-md text-primary underline underline-offset-4'

const PART_WORDS = { claimed: 'Claimed', unlocked: 'Ready to claim', locked: 'Locked', expired: 'Not claimed' } as const

/** Vesting (D1): each part of a link, and what happened to it. Returned parts link to the refund. */
function Parts({ tranches, assetCode, network }: { tranches: Link['tranches']; assetCode: string; network: string }) {
  const now = new Date()
  return (
    <ol className="mt-xs flex flex-col text-label-md font-normal text-on-surface-variant" data-testid="link-parts">
      {tranches.map((t) => {
        const state = trancheState(t, now)
        return (
          <li key={t.index} data-state={t.status === 'RECLAIMED' ? 'returned' : state}>
            Part {t.index}: {t.amount.toFixed()} {assetCode} · {t.status === 'RECLAIMED'
              ? t.reclaimTxHash ? <a href={explorerTxUrl(network, t.reclaimTxHash)} target="_blank" rel="noopener noreferrer" className="underline">Returned</a> : 'Returned'
              : state === 'locked' && t.unlockAt ? <>Unlocks <LocalTime iso={t.unlockAt.toISOString()} /></>
              : state === 'claimed' && t.claimTxHash ? <a href={explorerTxUrl(network, t.claimTxHash)} target="_blank" rel="noopener noreferrer" className="underline">Claimed</a>
              : PART_WORDS[state]}
          </li>
        )
      })}
    </ol>
  )
}

/** Everyone in a campaign: rows on a wide screen, stacked on a phone. `full` adds what only the complete list needs. */
export function PeopleList({ campaign, links, full = false, canTurnOff = false }: {
  campaign: { id: string; network: string; assetCode: string; claimPolicy: string; suspendedAt: Date | null; expiresAt: Date; expired: boolean }
  /** `number` is the person's place in the campaign; without it, `links` starts at the first person. */
  links: (Link & { number?: number })[]
  full?: boolean
  canTurnOff?: boolean
}) {
  const row = `${ROW} ${full ? COLUMNS.full : campaign.claimPolicy === 'CODE' ? COLUMNS.code : COLUMNS.short}`
  return (
    <>
      <div aria-hidden="true" className={`${row} max-lg:hidden border-b border-outline-variant py-[12px] text-label-md text-on-surface-variant`}>
        <span>Person</span><span>Amount</span><span>Status</span><span>Claimed by</span><span />
      </div>
      <ul data-testid="people">
        {links.map((link, index) => {
          const name = link.label || `Person ${link.number ?? index + 1}`
          const live = link.status === 'ACTIVE' && !link.suspendedAt && !campaign.suspendedAt && !campaign.expired
          const note = full && [link.reference, link.category].filter(Boolean).join(', ')
          return (
            <li key={link.id} className={`${row} border-b border-outline-variant py-md last:border-b-0`}>
              <span className="min-w-0 break-words font-semibold text-on-surface">
                {name}
                {note && <span className="block text-label-md font-normal text-on-surface-variant">{note}</span>}
                {link.recipientPublicKey && <span className="block text-label-md font-normal text-on-surface-variant">Only for <StellarAddress value={link.recipientPublicKey} /></span>}
                {link.tranches.length > 0 && <Parts tranches={link.tranches} assetCode={campaign.assetCode} network={campaign.network} />}
              </span>
              <span className="break-all text-right text-on-surface lg:text-left">{link.amount.toFixed()} {campaign.assetCode}</span>
              <span><StateBadge {...linkState({ status: link.status, suspendedAt: link.suspendedAt ?? campaign.suspendedAt, tranches: link.tranches }, campaign.expired)} /></span>
              <span className={link.claimedBy ? 'text-right text-label-md text-on-surface-variant lg:text-left' : 'hidden lg:block'}>
                {link.claimedBy && link.status === 'CLAIMED' && <><span className="sr-only">Claimed by </span><StellarAddress value={link.claimedBy} /></>}
                {full && link.claimMemo && <span className="block" title={`memo ${link.claimMemoType}`}>memo {link.claimMemo}</span>}
                {full && link.claimedAt && <span className="block"><LocalTime iso={link.claimedAt.toISOString()} /></span>}
              </span>
              <span className={clsx('flex flex-wrap items-center justify-end gap-x-md gap-y-xs text-right', full ? 'col-span-2 lg:col-span-1' : 'col-start-2 lg:col-start-auto')}>
                {full && link.claimTxHash && <a href={explorerTxUrl(campaign.network, link.claimTxHash)} target="_blank" rel="noopener noreferrer" aria-label={`See payment for ${name}`} className={TEXT_LINK}>See payment</a>}
                {link.status === 'CLAIMED' && link.claimedBy && (
                  // The signed receipt for this claim (#81): the file IS the signed bytes.
                  <a href={`/api/campaigns/${campaign.id}/links/${link.id}/receipt`} aria-label={`Get receipt for ${name}`} className={TEXT_LINK} data-testid="link-receipt">Get receipt</a>
                )}
                {live && <CopyLink publicKey={link.ephemeralPublicKey} name={name} />}
                {live && canTurnOff && <SuspendLinkButton campaignId={campaign.id} linkId={link.id} expiresAt={campaign.expiresAt.toISOString()} />}
              </span>
            </li>
          )
        })}
      </ul>
    </>
  )
}
