'use client'

/**
 * Gets the organizer's backup key: one passkey for every campaign, or their
 * twelve words where the device cannot do that. The phrase goes to the caller
 * and is not kept, stored or sent (lib/campaign/backup-key.ts).
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui'
import { BackupKeyUnsupported, backupKeySupported, createBackupKey, hasSavedBackupKey, unlockBackupKey } from '@/lib/campaign/backup-key'
import { PhrasePanel } from './phrase-panel'

export function BackupPanel({ onPhrase, onSkip, existingOnly = false }: {
  onPhrase: (phrase: string) => void
  /** Offered only where the campaign can go on without a key. */
  onSkip?: () => void
  /** Opening an existing campaign's links: a new key would never match. */
  existingOnly?: boolean
}) {
  const [saved] = useState(hasSavedBackupKey)
  const [supported, setSupported] = useState(true)
  const [words, setWords] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The passkey exists, and this device needs a second prompt to finish. */
  const [confirm, setConfirm] = useState<(() => Promise<string>) | null>(null)
  useEffect(() => { void backupKeySupported().then(setSupported) }, [])

  async function run(get: () => ReturnType<typeof createBackupKey> | Promise<string>) {
    setBusy(true)
    setError(null)
    try {
      const made = await get()
      if (typeof made === 'string') onPhrase(made)
      else if ('phrase' in made) onPhrase(made.phrase)
      else setConfirm(() => made.confirm)
    } catch (caught) {
      if (caught instanceof BackupKeyUnsupported) setError(`${caught.message} You can use 12 words instead.`)
      else if (caught instanceof DOMException && caught.name === 'NotAllowedError') setError('The passkey was not confirmed. Try again, or use 12 words instead.')
      else setError('The passkey could not be used here. Try again, or use 12 words instead.')
    } finally {
      setBusy(false)
    }
  }

  const skip = onSkip && (
    <Button type="button" variant="secondary" className="self-start" disabled={busy} onClick={onSkip} data-testid="backup-skip">Skip for now</Button>
  )

  if (words || !supported) {
    return (
      <div className="flex flex-col gap-sm">
        {!supported && <p className="text-label-md text-on-surface-variant">This browser cannot keep a backup key with a passkey, so Kleym uses 12 words instead.</p>}
        <PhrasePanel onConfirmed={onPhrase} existingOnly={existingOnly} />
        {supported && <button type="button" className="min-h-11 self-start text-label-md text-primary underline" onClick={() => setWords(false)}>Use a passkey instead</button>}
        {skip}
      </div>
    )
  }

  if (confirm) {
    return (
      <div className="flex flex-col items-start gap-sm" data-testid="backup-panel">
        <p role="status" className="text-label-md text-on-surface"><strong>Almost done.</strong> Your passkey is saved. This device asks once more to finish. If you used your phone, scan the new QR code with the same phone.</p>
        <div className="flex flex-wrap gap-sm">
          <Button type="button" disabled={busy} aria-busy={busy} onClick={() => void run(confirm)} data-testid="backup-confirm">{busy ? 'Waiting for your passkey…' : 'Finish'}</Button>
          {skip}
        </div>
        {error && <p role="alert" className="text-label-md text-error">{error}</p>}
        <button type="button" disabled={busy} className="min-h-11 text-label-md text-primary underline" onClick={() => { setConfirm(null); setError(null); setWords(true) }}>Use 12 words instead</button>
      </div>
    )
  }

  const known = saved || existingOnly
  return (
    <div className="flex flex-col items-start gap-sm" data-testid="backup-panel">
      <div className="flex flex-wrap gap-sm">
        <Button type="button" disabled={busy} aria-busy={busy} data-testid={known ? 'backup-unlock' : 'backup-create'}
          onClick={() => void run(known ? () => unlockBackupKey() : createBackupKey)}>
          {busy ? 'Waiting for your passkey…' : known ? 'Unlock with my passkey' : 'Set up backup key'}
        </Button>
        {skip}
      </div>
      {error && <p role="alert" className="text-label-md text-error">{error}</p>}
      <div className="flex flex-wrap gap-x-lg">
        {(saved || !existingOnly) && (
          <button type="button" disabled={busy} className="min-h-11 text-label-md text-primary underline" onClick={() => void run(() => unlockBackupKey('any'))} data-testid="backup-existing">
            {saved ? 'Use a different passkey' : 'I already have one'}
          </button>
        )}
        <button type="button" disabled={busy} className="min-h-11 text-label-md text-primary underline" onClick={() => setWords(true)} data-testid="backup-words">Use 12 words instead</button>
      </div>
    </div>
  )
}
