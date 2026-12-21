'use client'

/**
 * Download a campaign's links again, from the organizer's backup key (#77).
 *
 * Entirely in the browser: the phrase comes from their passkey or their words,
 * the keys are derived here, checked against the PUBLIC keys the server holds,
 * and written to disk by the same Blob path the wizard uses. Nothing leaves
 * the tab but the phrase's fingerprint comparison — and that happens here too,
 * against a value the page already had. Kleym cannot do this for the sender;
 * it does not have the phrase, and that is the point (AGENT.md §1).
 */
import { useState } from 'react'
import { Button } from '@/components/ui'
import { isValidPhrase, phraseFingerprint } from '@/lib/campaign/derive'
import { deriveEphemeralKeys, type Attestation } from '@/lib/campaign/keygen'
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

type Phase = 'closed' | 'open' | 'working' | 'done'

export function RegenerateCsv({
  campaignId,
  campaignName,
  linkCount,
  derivationIndex,
  keyFingerprint,
  withCodes,
  appUrl,
  amountPerLink,
  assetCode,
}: {
  campaignId: string
  campaignName: string
  linkCount: number
  derivationIndex: number
  keyFingerprint: string | null
  /** CODE policy (#79): the codes are derived beside the keys, so the regenerated file carries them. */
  withCodes: boolean
  appUrl: string
  amountPerLink: string
  assetCode: string
}) {
  const [phase, setPhase] = useState<Phase>('closed')
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx')
  const [error, setError] = useState<string | null>(null)
  const [filename, setFilename] = useState<string | null>(null)

  async function regenerate(phrase: string) {
    setError(null)
    if (!isValidPhrase(phrase)) return setError('Those are not valid backup words.')
    if (keyFingerprint && phraseFingerprint(phrase) !== keyFingerprint) {
      return setError('That is not the backup key this campaign was made with. Try another passkey, or the 12 words you saved.')
    }
    setPhase('working')
    try {
      const rows = await loadAllLinks(campaignId)
      if (rows.length === 0) throw new Error('This campaign has no registered links yet.')
      const keys = deriveEphemeralKeys(
        phrase,
        derivationIndex,
        Math.max(rows.length, linkCount),
        rows.map((row) => row.label ?? ''),
        rows.map((row): Attestation | null =>
          row.reference || row.category || row.note ? { reference: row.reference ?? null, category: row.category ?? null, note: row.note ?? null } : null,
        ),
        rows.map((row) => row.amount ?? null),
        { withCodes, ...(rows.some((row) => row.recipientEmail) ? { recipientEmails: rows.map((row) => row.recipientEmail ?? '') } : {}), ...(rows.some((row) => row.recipientPublicKey) ? { recipientPublicKeys: rows.map((row) => row.recipientPublicKey ?? '') } : {}) },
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

      const result = triggerDownload(keys, campaignName, appUrl, withCodes, format === 'xlsx' ? { amount: amountPerLink, assetCode } : null)
      setFilename(result.filename)
      setPhase('done')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The file could not be regenerated.')
      setPhase('open')
    }
  }

  return (
    <section className="solid-card mt-lg flex flex-col items-start gap-md p-lg">
      <div>
        <h2 className="text-headline-sm text-on-surface">Links file</h2>
        <p className="mt-xs text-label-md text-on-surface-variant">Your backup key makes the links again in this browser. Kleym has no copy of them.</p>
      </div>
      {phase === 'done' ? (
        <p role="status" data-testid="regenerate-done">Saved as {filename}. Every link matches this campaign.</p>
      ) : phase === 'working' ? (
        <p role="status">Making your links…</p>
      ) : phase === 'open' ? (
        <>
          <BackupPanel existingOnly onPhrase={(phrase) => void regenerate(phrase)} />
          {error && <p role="alert" className="text-label-md text-error">{error}</p>}
          <button type="button" className="min-h-11 text-label-md text-primary underline" onClick={() => { setError(null); setPhase('closed') }}>Cancel</button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-md">
          <Button variant="secondary" onClick={() => { setFormat('xlsx'); setPhase('open') }} data-testid="regenerate-open">Download links</Button>
          <button type="button" className="min-h-11 text-label-md text-primary underline" onClick={() => { setFormat('csv'); setPhase('open') }}>Download as CSV</button>
        </div>
      )}
    </section>
  )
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
