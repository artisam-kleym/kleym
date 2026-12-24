'use client'

/**
 * A campaign's links again, from the organizer's backup key (#77): the file, or one link to copy.
 *
 * Entirely in the browser: the phrase comes from their passkey or their words,
 * the keys are derived here, checked against the PUBLIC keys the server holds,
 * and kept only in this page's memory. Nothing leaves the tab. Kleym cannot do
 * this for the sender; it does not have the phrase, and that is the point
 * (AGENT.md §1).
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui'
import { claimUrl } from '@/lib/campaign/csv'
import { isValidPhrase, phraseFingerprint } from '@/lib/campaign/derive'
import { deriveEphemeralKeys, type Attestation, type EphemeralKey } from '@/lib/campaign/keygen'
import { triggerDownload } from '../new/download-gate'
import { BackupPanel } from '../new/backup-panel'

interface LinkRow {
  ephemeralPublicKey: string
  recipientPublicKey?: string | null
  recipientEmail?: string | null
  label: string | null
  reference?: string | null
  category?: string | null
  note?: string | null
  /** What this link pays (#73), fixed-point. */
  amount?: string | null
}

export interface LinksAccessCampaign {
  id: string
  name: string
  linkCount: number
  derivationIndex: number
  keyFingerprint: string | null
  /** CODE policy (#79): the codes are derived beside the keys, so they come back too. */
  withCodes: boolean
  amountPerLink: string
  assetCode: string
  appUrl: string
  /** Payment waits until the server knows this file was saved (SPEC.md §10.11). */
  needsExport?: boolean
}

type Want = 'xlsx' | 'csv' | 'copy'
type Panel = 'none' | 'unlock' | 'more'

interface Access {
  panel: Panel
  toggleMore: () => void
  /** Null when the links cannot be made again here: an older campaign, or a role that may not. */
  links: null | {
    withCodes: boolean
    copied: string | null
    download: (format: 'xlsx' | 'csv') => void
    copy: (publicKey: string, what: 'link' | 'code') => void
  }
}

const AccessContext = createContext<Access | null>(null)

function useAccess(): Access {
  const access = useContext(AccessContext)
  if (!access) throw new Error('LinksAccess is missing above this component')
  return access
}

/** Wraps the page body; `header` holds the buttons and `more` what the More button opens. */
export function LinksAccess({ campaign, header, more, children }: {
  campaign: LinksAccessCampaign | null
  header: ReactNode
  more?: ReactNode
  children: ReactNode
}) {
  const router = useRouter()
  const [panel, setPanel] = useState<Panel>('none')
  const [want, setWant] = useState<Want>('xlsx')
  const [working, setWorking] = useState(false)
  const [keys, setKeys] = useState<Map<string, EphemeralKey> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const unlockPanel = useRef<HTMLElement>(null)
  // Copy link can be pressed far down a long list, so the question has to come into view.
  useEffect(() => { if (panel === 'unlock') unlockPanel.current?.focus() }, [panel])

  function ask(next: Want) {
    setWant(next)
    setError(null)
    setNotice(null)
    setPanel('unlock')
    unlockPanel.current?.focus()
  }

  async function save(from: Map<string, EphemeralKey>, format: 'xlsx' | 'csv') {
    if (!campaign) return
    const { filename } = triggerDownload([...from.values()], campaign.name, campaign.appUrl, campaign.withCodes,
      format === 'xlsx' ? { amount: campaign.amountPerLink, assetCode: campaign.assetCode } : null)
    setNotice(`Saved as ${filename}. Every link matches this campaign.`)
    if (campaign.needsExport) {
      const recorded = await fetch(`/api/campaigns/${campaign.id}/export`, { method: 'POST' }).catch(() => null)
      if (recorded?.ok) router.refresh()
      else setNotice(`Saved as ${filename}, but Kleym could not record it. Press Download links again before you pay.`)
    }
  }

  async function unlock(phrase: string) {
    if (!campaign) return
    setError(null)
    if (!isValidPhrase(phrase)) return setError('Those are not valid backup words.')
    if (campaign.keyFingerprint && phraseFingerprint(phrase) !== campaign.keyFingerprint) {
      return setError('That is not the backup key this campaign was made with. Try another passkey, or the 12 words you saved.')
    }
    setWorking(true)
    try {
      const made = await makeLinks(phrase, campaign)
      setKeys(made)
      if (want === 'copy') setNotice('Your links are unlocked. Press Copy link next to a person.')
      else await save(made, want)
      setPanel('none')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Your links could not be made again.')
    } finally {
      setWorking(false)
    }
  }

  async function copy(publicKey: string, what: 'link' | 'code') {
    if (!campaign) return
    if (!keys) return ask('copy')
    const key = keys.get(publicKey)
    const text = what === 'code' ? key?.code : key && claimUrl(campaign.appUrl, key.secret)
    setCopied(null)
    try {
      if (!text) throw new Error()
      await navigator.clipboard.writeText(text)
      setCopied(`${publicKey}:${what}`)
      setNotice(what === 'code' ? 'Code copied. Send it separately from the link.' : 'Link copied. Send it only to that person.')
    } catch {
      setNotice('This browser blocked copying. Use Download links instead.')
    }
  }

  const value: Access = {
    panel,
    toggleMore: () => setPanel(panel === 'more' ? 'none' : 'more'),
    links: campaign && { withCodes: campaign.withCodes, copied, download: (format) => (keys ? void save(keys, format) : ask(format)), copy: (publicKey, what) => void copy(publicKey, what) },
  }

  return (
    <AccessContext.Provider value={value}>
      {header}
      {panel === 'unlock' && (
        <section ref={unlockPanel} tabIndex={-1} aria-labelledby="unlock-heading" className="solid-card flex scroll-mt-lg flex-col items-start gap-md p-lg">
          <div>
            <h2 id="unlock-heading" className="text-headline-sm text-on-surface">Unlock your links</h2>
            <p className="mt-xs text-label-md text-on-surface-variant">Your backup key makes the links again in this browser. Kleym has no copy of them.</p>
          </div>
          {working ? <p role="status">Making your links…</p> : <BackupPanel existingOnly onPhrase={(phrase) => void unlock(phrase)} />}
          {error && <p role="alert" className="text-label-md text-error">{error}</p>}
          <button type="button" className="min-h-11 text-label-md text-primary underline" onClick={() => setPanel('none')}>Cancel</button>
        </section>
      )}
      <p role="status" data-testid={notice?.startsWith('Saved') ? 'regenerate-done' : undefined} className={notice ? 'text-label-md text-on-surface-variant' : 'sr-only'}>{notice}</p>
      {more && <div id="more-actions" hidden={panel !== 'more'} className="solid-card p-lg">{more}</div>}
      {children}
    </AccessContext.Provider>
  )
}

export function DownloadLinks({ format = 'xlsx' }: { format?: 'xlsx' | 'csv' }) {
  const { links } = useAccess()
  if (!links) return null
  return format === 'xlsx'
    ? <Button type="button" variant="secondary" onClick={() => links.download('xlsx')} data-testid="regenerate-open">Download links</Button>
    : <Button type="button" variant="tertiary" onClick={() => links.download('csv')}>Download links as CSV</Button>
}

export function MoreButton() {
  const { panel, toggleMore } = useAccess()
  return <Button type="button" variant="tertiary" aria-expanded={panel === 'more'} aria-controls="more-actions" onClick={toggleMore} data-testid="more-actions-toggle">More</Button>
}

export function CopyLink({ publicKey, name }: { publicKey: string; name: string }) {
  const { links } = useAccess()
  if (!links) return null
  const button = (what: 'link' | 'code') => {
    const done = links.copied === `${publicKey}:${what}`
    return (
      <Button type="button" variant={done ? 'primary' : what === 'link' ? 'secondary' : 'tertiary'} className="py-xs" aria-label={`Copy ${what} for ${name}`} onClick={() => links.copy(publicKey, what)}>
        {done ? 'Copied' : `Copy ${what}`}
      </Button>
    )
  }
  return <span className="inline-flex flex-wrap justify-end gap-xs">{button('link')}{links.withCodes && button('code')}</span>
}

/** The campaign's keys by public key, or an error if a single one does not match what the server holds. */
async function makeLinks(phrase: string, campaign: LinksAccessCampaign): Promise<Map<string, EphemeralKey>> {
  const rows = await loadAllLinks(campaign.id)
  if (rows.length === 0) throw new Error('This campaign has no registered links yet.')
  const keys = deriveEphemeralKeys(
    phrase,
    campaign.derivationIndex,
    Math.max(rows.length, campaign.linkCount),
    rows.map((row) => row.label ?? ''),
    rows.map((row): Attestation | null =>
      row.reference || row.category || row.note ? { reference: row.reference ?? null, category: row.category ?? null, note: row.note ?? null } : null,
    ),
    rows.map((row) => row.amount ?? null),
    { withCodes: campaign.withCodes, ...(rows.some((row) => row.recipientEmail) ? { recipientEmails: rows.map((row) => row.recipientEmail ?? '') } : {}), ...(rows.some((row) => row.recipientPublicKey) ? { recipientPublicKeys: rows.map((row) => row.recipientPublicKey ?? '') } : {}) },
  ).slice(0, rows.length)

  /*
   * Every derived public key must match the row at the same position.
   * A single mismatch means this is not the campaign's phrase or index,
   * and a file of the wrong keys is worse than no file: the sender would
   * believe they had the secrets.
   */
  const mismatched = keys.filter((key, index) => key.publicKey !== rows[index]!.ephemeralPublicKey).length
  if (mismatched > 0) {
    throw new Error(`${mismatched} of ${rows.length} derived keys do not match this campaign’s links. Nothing was written.`)
  }
  return new Map(keys.map((key) => [key.publicKey, key]))
}

/** Every link, in LINK_ORDER, one page at a time — the same order the keys were registered in. */
async function loadAllLinks(campaignId: string): Promise<LinkRow[]> {
  const rows: LinkRow[] = []
  for (let page = 1; ; page += 1) {
    const response = await fetch(`/api/campaigns/${campaignId}/links?page=${page}&perPage=100`)
    if (!response.ok) throw new Error('The campaign’s links could not be loaded.')
    const body = (await response.json()) as { links: LinkRow[]; total: number }
    rows.push(...body.links)
    if (rows.length >= body.total || body.links.length === 0) return rows
  }
}
