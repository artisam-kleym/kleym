'use client'

/**
 * The recovery phrase (#77) as words: the fallback where a passkey cannot hold
 * the backup key, and the way back into campaigns made from words.
 *
 * The phrase is held in this component's state while it is on screen and
 * handed to the wizard by callback the moment the sender confirms — no
 * storage, no URL, no logging (AGENT.md §1, §4.5). Two confirmations gate the
 * way forward, and the second one names the trade honestly: one phrase now
 * reconstructs every campaign derived from it. That is a concentration of
 * risk as well as a reduction in the chance of loss, and the sender should
 * choose it knowing both.
 */
import { useState } from 'react'
import { Button, WarningPanel } from '@/components/ui'
import { generatePhrase, normalisePhrase, phraseInputStatus } from '@/lib/campaign/derive'

type Mode = 'choose' | 'new' | 'existing'

export function PhrasePanel({ onConfirmed, existingOnly = false }: { onConfirmed: (phrase: string) => void; existingOnly?: boolean }) {
  const first: Mode = existingOnly ? 'existing' : 'choose'
  const [mode, setMode] = useState<Mode>(first)
  const [phrase, setPhrase] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [stored, setStored] = useState(false)
  const [understood, setUnderstood] = useState(false)

  const words = phrase ? phrase.split(' ') : []
  const inputStatus = phraseInputStatus(typed)
  const existingValid = mode === 'existing' && typed.trim().length > 0 && inputStatus.valid
  const canConfirm = mode === 'new' ? phrase !== null && stored && understood : existingValid && (understood || existingOnly)

  function confirm() {
    const value = mode === 'new' ? phrase : normalisePhrase(typed)
    if (!value) return
    onConfirmed(value)
    // Drop the local copies; the wizard holds the one that matters now.
    setPhrase(null)
    setTyped('')
  }

  return (
    <div className="flex flex-col gap-md rounded-lg border border-outline-variant/50 bg-surface-container p-md" data-testid="phrase-panel">
      <div>
        <p className="text-label-md font-semibold text-on-surface">Your 12 words</p>
        <p className="mt-1 text-label-md text-on-surface-variant">
          {existingOnly
            ? 'Type the words you saved when you made this campaign. They stay in this tab and are never sent to Kleym.'
            : 'These words can bring back your links if you lose the file. Kleym never sees them and cannot recover them for you.'}
        </p>
      </div>

      {mode === 'choose' && (
        <div className="flex flex-wrap gap-sm">
          <Button type="button" onClick={() => { setPhrase(generatePhrase()); setMode('new') }} data-testid="phrase-new">
            Show me 12 new words
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode('existing')} data-testid="phrase-existing">
            I already have 12 words
          </Button>
        </div>
      )}

      {mode === 'new' && phrase && (
        <>
          <ol className="grid grid-cols-3 gap-xs font-mono text-label-md text-on-surface max-md:grid-cols-2" data-testid="phrase-words">
            {words.map((word, index) => (
              <li key={index} className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2">
                <span className="mr-2 text-on-surface-variant">{index + 1}.</span>
                {word}
              </li>
            ))}
          </ol>
          <p className="text-body-md text-on-surface-variant">
            Write these down, in order, on paper. This is the only time they are shown.
          </p>
          <label className="flex items-start gap-sm text-body-md text-on-surface">
            <input type="checkbox" checked={stored} onChange={(e) => setStored(e.target.checked)} className="mt-1 h-5 w-5" data-testid="phrase-stored" />
            <span>I have written down all twelve words and stored them where only I can reach them.</span>
          </label>
        </>
      )}

      {mode === 'existing' && (
        <>
          <label className="flex flex-col gap-xs">
            <span className="input-label">Your words</span>
            <textarea
              rows={3}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              aria-describedby="phrase-input-help phrase-input-status"
              aria-invalid={typed.trim().length > 0 && !existingValid}
              data-testid="phrase-input"
              className="rounded-lg border border-outline bg-surface-container-low px-4 py-3 font-mono text-label-md text-on-surface"
            />
          </label>
          <p id="phrase-input-help" className="text-body-md text-on-surface-variant">
            Paste your saved Kleym campaign words in their original numbered order. Spaces, new lines and numbered lists are accepted.
          </p>
          <p id="phrase-input-status" aria-live="polite" className="font-mono text-label-sm text-on-surface-variant">
            {typed.trim().length > 0 ? `${inputStatus.wordCount} words detected${existingValid ? ' · Valid recovery phrase' : ''}` : 'Enter your saved recovery phrase.'}
          </p>
          {typed.trim().length > 0 && !existingValid && (
            <p role="alert" className="font-mono text-label-sm text-error">
              {inputStatus.reason === 'count'
                ? 'A recovery phrase must have 12, 15, 18, 21 or 24 words. Check that every word was copied.'
                : inputStatus.reason === 'words'
                  ? 'Some entries are not English recovery words. Check spelling and keep any numbering in order from 1.'
                  : 'All words are recognized, but the phrase fails its recovery check. Check the exact words and their numbered order against your saved copy.'}
            </p>
          )}
        </>
      )}

      {mode !== 'choose' && (
        <>
          {!existingOnly && (
            <>
              <WarningPanel heading="Keep these words private" consequence="If they leak, every campaign made from them is exposed at once.">
                The same words work for all your campaigns. Kleym has no copy and cannot help if they are lost.
              </WarningPanel>
              <label className="flex items-start gap-sm text-body-md text-on-surface">
                <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 h-5 w-5" data-testid="phrase-understood" />
                <span>I understand these words protect every campaign I make with them.</span>
              </label>
            </>
          )}
          <div className="flex flex-wrap gap-sm">
            <Button type="button" onClick={confirm} disabled={!canConfirm} data-testid="phrase-confirm">
              Continue
            </Button>
            {!existingOnly && <Button type="button" variant="tertiary" onClick={() => { setMode(first); setPhrase(null); setTyped(''); setStored(false); setUnderstood(false) }}>
              Start over
            </Button>}
          </div>
        </>
      )}
    </div>
  )
}
