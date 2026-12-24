'use client'

/**
 * Step 3 — everything that must be true before paying, then one button.
 *
 * The order behind that button is fixed and must not be rearranged: make the
 * links in browser memory, save the file, and only then ask the wallet to pay
 * (SPEC.md §5.3). The backup key comes before all of it, because the links
 * are made from it and it is what brings them back if the file is lost. It can
 * be skipped; then the person confirms the file arrived before paying.
 */
import Decimal from 'decimal.js'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button, Input, SolidCard } from '@/components/ui'
import type { CostBreakdown } from '@/lib/campaign/cost'
import { expiryDescription, expiryShort } from '@/lib/campaign/expiry'
import { lanternSnapshot, subscribeLantern } from '@/lib/wallet/lantern'
import { phoneBrowserSnapshot, subscribePhoneBrowser } from '@/lib/wallet/phone'
import Link from 'next/link'
import { BackupPanel } from './backup-panel'
import { PrizeAmounts } from './prize-amounts'
import type { ClaimPolicy } from './steps'
import type { BatchProgress, Phase } from './use-wizard'

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`

export function CheckStep({
  draft, labels, amounts, assigned, assignedError, claimPolicy, cost, affordable, balances, screening,
  accountExists, checking, lookupFailed, onRetryBalance, fixedAccount, onAccount,
  onConnect, walletConnecting, walletNotice, backupReady, onPhrase, showPhrase,
  backupSkipped, onSkipBackup, newCampaignInstead, savedFile, onFileFound, onSaveAgain,
  phase, progress, started, error, onCreate, back,
}: {
  draft: { senderPublicKey: string; assetCode: string; assetIssuer: string; amountPerLink: string; linkCount: number; expiresAt: string }
  labels: string[]
  amounts: (string | null)[]
  assigned: string[]
  /** The wallet that pays may turn out to be one of the recipients. */
  assignedError: string | null
  claimPolicy: ClaimPolicy
  cost: CostBreakdown | null
  affordable: { asset: boolean; reserve: boolean } | null
  balances: { assetCode: string; assetIssuer: string | null; balance: string }[]
  screening: boolean
  accountExists: boolean | null
  checking: boolean
  lookupFailed: boolean
  onRetryBalance: () => void
  /** A renewal or prepared run pays from the account it was made with. */
  fixedAccount: boolean
  onAccount: (address: string) => void
  onConnect: () => void
  walletConnecting: boolean
  /** Desktop wallet changes since connecting (#151): a switched account or a wrong network. */
  walletNotice: { text: string; blocking: boolean } | null
  backupReady: boolean
  onPhrase: (phrase: string) => void
  /** Read only when asked: the words are not part of the page until then. */
  showPhrase: () => string | null
  backupSkipped: boolean
  /** Null where a key is required: a renewal. */
  onSkipBackup: ((skipped: boolean) => void) | null
  /** A renewal nobody has started: the money is back in the wallet, so a new campaign is a way out. */
  newCampaignInstead: boolean
  /** The file just saved, while there is no backup key and nobody has said it arrived. Payment waits for that. */
  savedFile: string | null
  onFileFound: () => void
  onSaveAgain: () => void
  phase: Phase
  progress: BatchProgress
  /** Links exist, so what they were made for can no longer change here. */
  started: boolean
  error: string | null
  onCreate: () => void
  /** Sits beside the pay button, as on every other step. */
  back?: ReactNode
}) {
  const inLantern = useSyncExternalStore(subscribeLantern, lanternSnapshot, () => false)
  const phoneBrowser = useSyncExternalStore(subscribePhoneBrowser, phoneBrowserSnapshot, () => false)
  const [words, setWords] = useState<string[] | null>(null)
  const wallet = inLantern ? 'Lantern' : 'Varial Wallet'
  const people = `${draft.linkCount} ${draft.linkCount === 1 ? 'person' : 'people'}`
  const held = balances.find((b) => b.assetCode === draft.assetCode && (b.assetIssuer ?? '') === draft.assetIssuer)
  const have = held ? new Decimal(held.balance).toFixed() : '0'

  const walletReady = accountExists === true && !walletNotice?.blocking
  const fundsReady = walletReady && affordable !== null && affordable.asset && affordable.reserve
  const ready = fundsReady && (backupReady || backupSkipped) && assignedError === null
  const batching = phase === 'batching'

  return (
    <>
      <SolidCard className="flex flex-col gap-sm">
        {!draft.senderPublicKey
          ? <Check state="todo" title="Connect your wallet" help="The prizes are paid from this wallet. Connecting does not pay anything yet." />
          : walletNotice ? <Check state={walletNotice.blocking ? 'problem' : 'ok'} title="Check your wallet" testId="sender-wallet-notice" help={walletNotice.text} />
            : checking ? <Check state="todo" title="Checking your wallet…" help={short(draft.senderPublicKey)} />
              : lookupFailed ? (
                <Check state="problem" title="We could not check your wallet" help="This is usually a short network problem.">
                  <Button type="button" variant="secondary" onClick={onRetryBalance}>Retry balance check</Button>
                </Check>
              )
                : accountExists === false ? <Check state="problem" title="This wallet is not active yet" help={`${short(draft.senderPublicKey)} has never received anything on this network. Add funds to it, or use another wallet.`} />
                  : accountExists ? <Check state="ok" title="Wallet ready" help={`Paying from ${short(draft.senderPublicKey)}.`} />
                    : <Check state="problem" title="That is not a wallet address" help="It starts with G and has 56 characters." />}

        {!fixedAccount && !started && (
          <div className="flex flex-col items-start gap-xs pl-[48px]">
            <Button type="button" variant={walletReady ? 'secondary' : 'primary'} onClick={onConnect} disabled={walletConnecting} aria-busy={walletConnecting} data-testid="sender-connect-wallet">
              {walletConnecting ? 'Connecting wallet…' : walletReady ? 'Use another wallet' : `Connect ${wallet}${phoneBrowser && !inLantern ? ' on phone' : ''}`}
            </Button>
            <details className="w-full">
              <summary className="min-h-11 cursor-pointer content-center text-label-md text-primary">Type the wallet address instead</summary>
              <Input label="Wallet address" name="senderPublicKey" value={draft.senderPublicKey} onChange={(e) => onAccount(e.target.value.trim())}
                spellCheck={false} autoComplete="off" helper="You still approve the payment in that wallet." />
            </details>
          </div>
        )}

        {walletReady && (
          !cost || !affordable ? <Check state="todo" title="Checking the cost…" help="If this does not finish, reload the page." />
            : !affordable.asset ? <Check state="problem" title={have === '0' ? `Your wallet has no ${draft.assetCode} yet` : `Not enough ${draft.assetCode}`} help={`You have ${have} ${draft.assetCode}. This needs ${cost.totalAmount}.`} />
              : !affordable.reserve ? <Check state="problem" title="Not enough XLM" help={`Your wallet also needs ${new Decimal(cost.totalReserve).plus(cost.totalFee).toFixed()} XLM for a deposit and network fees${draft.assetIssuer === '' ? ', on top of the prizes' : ''}. The deposit comes back.`} />
                : <Check state="ok" title={`Enough ${draft.assetCode}`} help={`You have ${have} ${draft.assetCode}. This needs ${cost.totalAmount}.`} />
        )}

        {assignedError && <Check state="problem" title="Check your list of people" help={`${assignedError} Go back to change it, or use another wallet.`} />}

        {backupReady ? (
          <Check state="ok" title="Backup key ready" help="It can bring back these links if you lose the file. It works for all your campaigns.">
            {words ? (
              <div>
                <ol className="grid grid-cols-2 gap-xs font-mono text-label-md sm:grid-cols-3" data-testid="paper-words">
                  {words.map((word, index) => <li key={index} className="rounded-lg border border-outline-variant px-sm py-xs">{index + 1}. {word}</li>)}
                </ol>
                <p className="mt-xs text-label-md text-on-surface-variant">Write them on paper and keep them private: they open every campaign you make with this key.</p>
                <button type="button" className="min-h-11 text-label-md text-primary underline" onClick={() => setWords(null)}>Hide the words</button>
              </div>
            ) : (
              <button type="button" className="min-h-11 self-start text-label-md text-primary underline" onClick={() => setWords(showPhrase()?.split(' ') ?? null)}>Show a paper copy (12 words)</button>
            )}
          </Check>
        ) : backupSkipped ? (
          <Check state="ok" title="No backup key" testId="backup-skipped" help="Keep your links file safe. If you lose it, Kleym cannot bring your links back. You can still take back money nobody claimed after the deadline.">
            {!started && <button type="button" className="min-h-11 self-start text-label-md text-primary underline" onClick={() => onSkipBackup?.(false)}>Set up a backup key</button>}
          </Check>
        ) : (
          <Check state="todo" title={onSkipBackup ? 'Set up a backup key (optional)' : 'Set up your backup key'} help="It brings back your links if you lose the file. You do this once, with your fingerprint, face or screen lock. Kleym never sees it.">
            <BackupPanel onPhrase={onPhrase} onSkip={onSkipBackup ? () => onSkipBackup(true) : undefined} />
            {newCampaignInstead && (
              <p className="text-body-md text-on-surface-variant" data-testid="renew-without-key">
                Can’t set one up? The money is already back in your wallet, so you can <Link href="/campaigns/new" className="text-primary underline">send a new campaign instead</Link>.
              </p>
            )}
          </Check>
        )}
      </SolidCard>

      {cost && (
        <section aria-label="Summary" className="rounded-xl bg-primary-container/10 p-lg">
          <h2 className="text-headline-sm text-primary">You’ll send {cost.totalAmount} {draft.assetCode} to {people}.</h2>
          <p className="mt-xs text-on-surface-variant">
            {cost.sponsored ? 'Kleym pays the network costs.' : `Network fees are ${cost.totalFee} XLM, plus a ${cost.totalReserve} XLM deposit that comes back when links are claimed or taken back.`}
            {' '}Links work until {expiryShort(draft.expiresAt)}.
          </p>
          <details className="mt-sm">
            <summary className="min-h-11 cursor-pointer content-center text-label-md text-primary">Details</summary>
            <dl className="detail-list text-label-md">
              <Detail term="Links" testId="review-link-count">{draft.linkCount}</Detail>
              {cost.balances !== draft.linkCount && <Detail term="Payments on Stellar" testId="review-balance-count">{cost.balances} ({cost.balances / draft.linkCount} parts per link)</Detail>}
              <Detail term="Wallet approvals">{cost.signatures}</Detail>
              <Detail term={cost.sponsored ? 'Deposit paid by Kleym' : 'Deposit'}>{cost.totalReserve} XLM</Detail>
              <Detail term={cost.sponsored ? 'Highest fee, paid by Kleym' : 'Highest fee'}>{cost.totalFee} XLM</Detail>
              <Detail term="Deadline" testId="review-deadline">{expiryDescription(draft.expiresAt)}</Detail>
            </dl>
          </details>
          {(assigned.length > 0 || amounts.some((amount) => amount !== null)) && (
            <div className="mt-md">
              <PrizeAmounts wallets={assigned.length > 0 ? assigned : undefined} count={draft.linkCount} labels={labels} amounts={amounts} defaultAmount={draft.amountPerLink} assetCode={draft.assetCode} onAmount={() => undefined} onReset={() => undefined} readOnly />
            </div>
          )}
          {claimPolicy === 'wallet' && <p className="mt-sm text-label-md text-on-surface-variant">Each prize can only be claimed by the wallet next to it.</p>}
        </section>
      )}

      {error && <p role="alert" data-testid="sender-wallet-error" className="text-error">{error}</p>}

      {savedFile && !batching ? (
        <section aria-labelledby="file-heading" className="rounded-xl bg-[#fcf1e2] p-lg" data-testid="file-question">
          <div role="alert">
            <h2 id="file-heading" className="text-headline-sm text-on-surface">Did your links file save?</h2>
            <p className="mt-xs text-on-surface">Look for <strong className="break-all">{savedFile}</strong> in your Downloads. It is the only copy of your links. Nothing has been paid yet.</p>
          </div>
          <div className="mt-md flex flex-wrap gap-sm">
            <Button type="button" onClick={onFileFound} disabled={!ready} data-testid="file-found">Yes, continue to pay</Button>
            <Button type="button" variant="secondary" onClick={onSaveAgain} data-testid="file-again">Save it again</Button>
          </div>
          {back && <div className="mt-sm">{back}</div>}
        </section>
      ) : <div className="flex flex-wrap items-center justify-between gap-md">
        {back}
        <Button type="button" variant="claim" onClick={() => { setWords(null); onCreate() }} disabled={!ready || batching} data-testid="create-links" className="px-lg">
          {batching
            ? `Approve in ${wallet}${progress.total > 1 ? ` (${progress.signed + 1} of ${progress.total})` : ''}…`
            : ready ? `Approve in ${wallet} and create` : fundsReady && assignedError === null && onSkipBackup ? 'Set up or skip the backup key' : 'Finish the steps above'}
        </Button>
        <p role="status" className="w-full text-right text-label-md text-on-surface-variant">
          {batching
            ? `Your links file is saved. Keep this page open.${screening ? ' Your organisation checks each payment first, which can take a few seconds.' : ''}`
            : ready ? 'Your links are saved to your device as an Excel file first. Then your wallet asks you to approve.' : ''}
        </p>
      </div>}
    </>
  )
}

const MARKS = {
  ok: ['✓', 'bg-primary text-on-primary', 'Done:'],
  problem: ['!', 'bg-error text-on-primary', 'Needs fixing:'],
  todo: ['', 'border-2 border-outline', 'To do:'],
} as const

function Check({ state, title, help, testId, children }: { state: keyof typeof MARKS; title: string; help: string; testId?: string; children?: ReactNode }) {
  const [mark, dot, spoken] = MARKS[state]
  return (
    <div className={`flex gap-md rounded-lg p-sm ${state === 'problem' ? 'bg-error-container/40' : ''}`} role={state === 'problem' ? 'alert' : undefined}>
      <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[50%] text-label-md font-bold ${dot}`}>{mark}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-xs">
        <p className="font-semibold text-on-surface"><span className="sr-only">{spoken} </span>{title}</p>
        <p data-testid={testId} className="break-words text-label-md text-on-surface-variant">{help}</p>
        {children}
      </div>
    </div>
  )
}

function Detail({ term, testId, children }: { term: string; testId?: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-on-surface-variant">{term}</dt>
      <dd className="min-w-0 break-words text-on-surface" data-testid={testId}>{children}</dd>
    </>
  )
}
