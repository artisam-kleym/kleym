'use client'

/** Step 4 — the links, once the network has confirmed the payment. */
import { useState } from 'react'
import { Button } from '@/components/ui'
import { claimUrl } from '@/lib/campaign/csv'
import type { EphemeralKey } from '@/lib/campaign/keygen'
import type { BatchProgress } from './use-wizard'

const PAGE = 25

export function LinksStep({ keys, appUrl, amountPerLink, assetCode, recoverable, complete, progress, error, filename, onDownload, onFinish }: {
  keys: EphemeralKey[]
  appUrl: string
  amountPerLink: string
  assetCode: string
  /** False when the backup key was skipped: the file is the only copy. */
  recoverable: boolean
  /** False when some wallet approvals did not go through: those links have no money in them yet. */
  complete: boolean
  progress: BatchProgress
  error: string | null
  filename: string | null
  onDownload: (format: 'xlsx' | 'csv') => void
  onFinish: () => void
}) {
  const [copied, setCopied] = useState<string | null>(null)
  const [shown, setShown] = useState(PAGE)
  const withCodes = keys.some((key) => key.code !== null)
  const host = appUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(id)
    } catch {
      setCopied('failed')
    }
  }

  const downloads = (
    <div className="flex flex-wrap items-center gap-md">
      <Button type="button" variant="secondary" onClick={() => onDownload('xlsx')} data-testid="download-xlsx">Download as Excel</Button>
      {complete && (
        <Button type="button" variant="tertiary" onClick={() => void copy('all', keys.map((key, i) => [key.label || `Person ${i + 1}`, claimUrl(appUrl, key.secret), ...(withCodes ? [key.code] : [])].join('\t')).join('\n'))}>
          {copied === 'all' ? 'Copied' : 'Copy all links'}
        </Button>
      )}
      <button type="button" className="min-h-11 text-label-md text-primary underline" onClick={() => onDownload('csv')} data-testid="download-csv">Download as CSV</button>
    </div>
  )
  const finish = <Button type="button" className="px-lg" onClick={onFinish} data-testid="go-to-campaign">Go to campaign</Button>

  if (!complete) {
    return (
      <>
        <h1 className="text-headline-lg text-primary">Not finished yet</h1>
        <p role="alert" className="text-on-surface">
          {progress.signed} of {progress.total} payments went through. Do not send any links yet: open the campaign to finish.
        </p>
        {error && <p className="text-error">{error}</p>}
        <p className="text-label-md text-on-surface-variant">Your links are saved in {filename}. Keep that file.</p>
        {downloads}
        <div className="flex justify-end">{finish}</div>
      </>
    )
  }

  return (
    <>
      <div className="flex items-center gap-md">
        <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[50%] bg-primary text-headline-sm text-on-primary">✓</span>
        <div>
          <h1 className="text-headline-lg text-primary">Your prize links are ready</h1>
          <p className="text-on-surface-variant">
            Send each person their own link. Keep them private: a link is the prize.
            {withCodes && ' Send the secret code in a different way, for example by chat.'}
          </p>
        </div>
      </div>

      <ul className="solid-card min-w-0 overflow-hidden" data-testid="link-list">
        {keys.slice(0, shown).map((key, index) => {
          const name = key.label || `Person ${index + 1}`
          return (
            <li key={key.publicKey} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-xs border-b border-outline-variant px-lg py-md last:border-b-0 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.2fr)_auto]">
              <span className="break-words font-semibold text-on-surface">{name}</span>
              <span className="text-right text-on-surface-variant">{key.amount ?? amountPerLink} {assetCode}</span>
              {/* Never the whole link: this list is easy to photograph or screen-share. */}
              <span className="min-w-0 truncate font-mono text-label-sm text-on-surface-variant">{host}/claim#…{key.secret.slice(-4)}</span>
              <span className="flex flex-wrap justify-end gap-xs">
                <Button type="button" variant={copied === `${index}` ? 'primary' : 'secondary'} className="py-xs" aria-label={`Copy link for ${name}`} onClick={() => void copy(`${index}`, claimUrl(appUrl, key.secret))}>{copied === `${index}` ? 'Copied' : 'Copy link'}</Button>
                {key.code && <Button type="button" variant={copied === `${index}c` ? 'primary' : 'tertiary'} className="py-xs" aria-label={`Copy code for ${name}`} onClick={() => void copy(`${index}c`, key.code!)}>{copied === `${index}c` ? 'Copied' : 'Copy code'}</Button>}
              </span>
            </li>
          )
        })}
      </ul>
      {shown < keys.length && <Button type="button" variant="tertiary" className="self-start" onClick={() => setShown(shown + PAGE)}>Show more ({keys.length - shown} left)</Button>}
      <p role="status" className={copied === 'failed' ? 'text-error' : 'sr-only'}>{copied === 'failed' ? 'This browser blocked copying. Use the downloaded file instead.' : copied ? 'Copied' : ''}</p>
      {error && <p role="alert" className="text-error">{error}</p>}

      {downloads}
      <div className="flex flex-wrap items-center justify-between gap-md">
        <p className="min-w-[240px] flex-1 text-label-md text-on-surface-variant">{recoverable ? `${filename} is on your device. Lost it? Your backup key can make it again from the campaign page.` : `Keep ${filename} safe. It is the only copy of your links, and Kleym cannot make them again.`}</p>
        {finish}
      </div>
    </>
  )
}
