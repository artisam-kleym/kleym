'use client'

import Decimal from 'decimal.js'
import { useState, type ReactNode } from 'react'
import { Input, SolidCard } from '@/components/ui'
import type { CostBreakdown } from '@/lib/campaign/cost'
import type { stellarMetadata } from '@/lib/stellar/network'
import { isStellarAmount, MAX_STELLAR_AMOUNT } from '@/lib/stellar/amount'
import { ExpiryPicker, choiceStyle } from './expiry-picker'
import { EmailRecipients } from './email-recipients'
import { WalletRecipients } from './wallet-recipients'
import { PrizeAmounts } from './prize-amounts'
import { NetworkPicker } from './network-picker'

export type ClaimPolicy = 'open' | 'code' | 'email' | 'passkey' | 'wallet'
export type PeopleMode = 'names' | 'count'

/** Closed until asked for. `open` forces it when something inside needs fixing. */
export function MoreOptions({ title = 'More options', open = false, children }: { title?: string; open?: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details open={open || expanded} onToggle={(event) => setExpanded(event.currentTarget.open)} className="solid-card min-w-0 px-lg py-md" data-testid="more-options">
      <summary className="min-h-11 cursor-pointer content-center font-semibold text-primary">{title}</summary>
      <div className="flex flex-col gap-lg pt-md pb-sm">{children}</div>
    </details>
  )
}

/** Step 1 — how much, and for whom. */
export function WhatStep({
  stellar, networkWorkspaces, draft, onChange, balances, mode, onMode, namesText, onNames, labels, labelError,
  amounts, onAmount, onResetAmounts, cost, maxLinks, renewal = false,
}: {
  stellar: ReturnType<typeof stellarMetadata>
  networkWorkspaces?: import('@/lib/stellar/network-workspaces').NetworkWorkspaces
  draft: { name: string; assetCode: string; assetIssuer: string; amountPerLink: string; linkCount: number }
  onChange: (patch: Partial<typeof draft>) => void
  /** Known only once a wallet is connected in step 3. */
  balances: { assetCode: string; assetIssuer: string | null; balance: string }[]
  mode: PeopleMode
  onMode: (mode: PeopleMode) => void
  namesText: string
  onNames: (raw: string) => void
  labels: string[]
  labelError: string | null
  amounts: (string | null)[]
  onAmount: (index: number, value: string) => void
  onResetAmounts: () => void
  cost: CostBreakdown | null
  maxLinks: number
  renewal?: boolean
}) {
  const usdc = stellar.defaultAsset
  // Always USDC and XLM; anything else only when the connected wallet holds it.
  // USDC from any issuer but Circle is never offered.
  const assets = [
    { assetCode: usdc.assetCode, assetIssuer: usdc.assetIssuer },
    { assetCode: 'XLM', assetIssuer: '' },
    ...balances.filter((b) => b.assetIssuer !== null && b.assetCode !== 'USDC').map((b) => ({ assetCode: b.assetCode, assetIssuer: b.assetIssuer! })),
  ]
  const selected = `${draft.assetCode}:${draft.assetIssuer}`
  if (!assets.some((a) => `${a.assetCode}:${a.assetIssuer}` === selected)) assets.push({ assetCode: draft.assetCode, assetIssuer: draft.assetIssuer })
  const amountError = draft.amountPerLink !== '' && !isStellarAmount(draft.amountPerLink)

  return (
    <>
      <SolidCard className="flex flex-col gap-lg">
        <div className="flex flex-col gap-sm">
          <label htmlFor="amountPerLink" className="font-semibold text-on-surface">How much does each person get?</label>
          <div className="amount-field flex w-full max-w-[320px] items-stretch">
            <input
              id="amountPerLink" name="amountPerLink" value={draft.amountPerLink} inputMode="decimal" autoComplete="off" required
              aria-describedby="amount-help" aria-invalid={amountError || undefined}
              onChange={(e) => onChange({ amountPerLink: e.target.value.trim() })}
              className="min-w-0 flex-1 rounded-l-lg border border-outline px-md py-sm text-headline-sm text-on-surface"
            />
            <span className="flex items-center border border-l-0 border-outline bg-secondary-container px-md font-semibold text-primary">{draft.assetCode}</span>
          </div>
          <p id="amount-help" className={`text-label-md ${amountError ? 'text-error' : 'text-on-surface-variant'}`}>
            {amountError
              ? `Enter a number above 0, with up to 7 decimal places and at most ${MAX_STELLAR_AMOUNT}.`
              : draft.assetCode !== 'USDC' ? `Each person receives this much ${draft.assetCode}.`
                : stellar.isRealMoney ? 'USDC is a digital dollar: 1 USDC is worth about 1 US dollar.' : stellar.valueNotice}
          </p>
        </div>

        <fieldset className="flex min-w-0 flex-col gap-sm">
          <legend className="mb-sm font-semibold text-on-surface">Who is it for?</legend>
          <div className="flex flex-wrap gap-sm">
            {([['names', 'A list of names'], ['count', 'Just a number of people']] as const).map(([value, title]) => (
              <button key={value} type="button" aria-pressed={mode === value} disabled={renewal} onClick={() => onMode(value)} className={`min-h-11 px-md py-sm font-medium ${choiceStyle(mode === value)}`}>{title}</button>
            ))}
          </div>
          {mode === 'names' ? (
            <>
              <label htmlFor="names" className="text-label-md text-on-surface-variant">One name per line. Each person gets their own link.</label>
              <textarea id="names" name="names" rows={5} value={namesText} onChange={(e) => onNames(e.target.value)} placeholder={'Ana\nBen\nCarla'}
                aria-invalid={labelError ? true : undefined} aria-describedby="names-status"
                className="rounded-lg border border-outline px-md py-sm text-on-surface" />
              <p id="names-status" role={labelError ? 'alert' : 'status'} className={`text-label-md ${labelError ? 'text-error' : 'text-on-surface-variant'}`}>
                {labelError ?? (labels.length > 0 ? `${labels.length} ${labels.length === 1 ? 'person' : 'people'}` : 'Only you see these names.')}
              </p>
            </>
          ) : (
            <div className="max-w-40">
              <Input label="How many people?" name="linkCount" type="number" min={1} max={maxLinks} disabled={renewal}
                value={draft.linkCount ? String(draft.linkCount) : ''} onChange={(e) => onChange({ linkCount: Math.trunc(Number(e.target.value)) })}
                error={draft.linkCount > maxLinks ? `At most ${maxLinks.toLocaleString()}.` : undefined} required />
            </div>
          )}
          {draft.linkCount > 0 && isStellarAmount(draft.amountPerLink) && (
            <PrizeAmounts count={Math.min(draft.linkCount, maxLinks)} labels={labels} amounts={amounts} defaultAmount={draft.amountPerLink} assetCode={draft.assetCode} onAmount={onAmount} onReset={onResetAmounts} disabled={renewal} />
          )}
        </fieldset>

        <Input label="What is this for? (optional)" name="name" value={draft.name} maxLength={80} onChange={(e) => onChange({ name: e.target.value })}
          placeholder="Holiday raffle" helper="A name to find it later. Only you see it." />
      </SolidCard>

      <MoreOptions>
        <div className="flex flex-col gap-xs">
          <label htmlFor="asset" className="input-label">Currency</label>
          <select id="asset" name="asset" value={selected} className="min-h-11 rounded-lg border border-outline px-md py-sm text-on-surface"
            onChange={(e) => {
              const [assetCode, assetIssuer = ''] = e.target.value.split(':')
              if (assetCode) onChange({ assetCode, assetIssuer })
            }}>
            {assets.map((asset) => {
              const held = balances.find((b) => b.assetCode === asset.assetCode && (b.assetIssuer ?? '') === asset.assetIssuer)
              return <option key={`${asset.assetCode}:${asset.assetIssuer}`} value={`${asset.assetCode}:${asset.assetIssuer}`}>{asset.assetCode}{held ? ` (you have ${new Decimal(held.balance).toFixed()})` : ''}</option>
            })}
          </select>
          <p className="text-label-md text-on-surface-variant">Other currencies in your wallet appear here after you connect it in step 3.</p>
        </div>
        <NetworkPicker network={stellar.network} workspaces={networkWorkspaces} />
      </MoreOptions>

      <p className="text-body-md text-on-surface" role="status" data-testid="running-total">
        {cost && draft.linkCount > 0 && <>Total: <strong>{cost.totalAmount} {draft.assetCode}</strong> for {draft.linkCount} {draft.linkCount === 1 ? 'person' : 'people'}</>}
      </p>
    </>
  )
}

const POLICIES = [
  ['open', 'Anyone with the link', 'The simplest. Whoever opens the link can claim it, so share it privately.'],
  ['code', 'Link plus a secret code', 'You send the code separately, for example by chat. Kleym asks for it before paying.'],
  ['email', 'Link plus their email', 'They type a 6-digit code we email them. You paste the emails below.'],
  ['wallet', 'Only a specific wallet', 'For people who already have a Stellar wallet. A leaked link cannot pay anyone else.'],
] as const

/** Step 2 — who may claim, and until when. */
export function WhoStep({
  draft, claimPolicy, onClaimPolicy, emailAvailable = false,
  assignedText, assignedError, onAssigned, labels, onEmailImport, onWalletImport,
  expiryChoice, expiryError, onExpiry, maxLinks,
  vesting = null, needsAttention = false,
  receiveAsRaw, receiveAsError, onReceiveAs, allowExchangeDeposit, onAllowExchangeDeposit, emailReceipts, onEmailReceipts,
  reminderAvailable = false, reminderDays, onReminderDays,
}: {
  draft: { linkCount: number; expiresAt: string; assetCode: string }
  claimPolicy: ClaimPolicy
  onClaimPolicy: (policy: ClaimPolicy) => void
  emailAvailable?: boolean
  /** One email or wallet address per line, in the order of the people in step 1. */
  assignedText: string
  assignedError: string | null
  onAssigned: (raw: string) => void
  labels: string[]
  onEmailImport: (rows: import('@/lib/campaign/email-recipients').EmailRecipients) => void
  onWalletImport: (rows: import('@/lib/campaign/wallet-recipients').WalletRecipients) => void
  expiryChoice: import('@/lib/campaign/expiry').ExpiryChoice
  expiryError: string | null
  onExpiry: (value: string, choice: import('@/lib/campaign/expiry').ExpiryChoice) => void
  maxLinks: number
  vesting?: ReactNode
  /** Something under More options is invalid, so it must not stay hidden. */
  needsAttention?: boolean
  receiveAsRaw: string
  receiveAsError: string | null
  onReceiveAs: (raw: string) => void
  allowExchangeDeposit: boolean
  onAllowExchangeDeposit: (allow: boolean) => void
  emailReceipts: boolean
  onEmailReceipts: (send: boolean) => void
  /** Historical Testnet email delivery only (#78). */
  reminderAvailable?: boolean
  reminderDays: number[]
  onReminderDays: (days: number[]) => void
}) {
  const assigning = claimPolicy === 'email' || claimPolicy === 'wallet'
  const what = claimPolicy === 'email' ? 'email' : 'wallet address'
  // Passkey claims (#79) are not offered, but a template or renewal may already carry them.
  const policies = claimPolicy === 'passkey'
    ? [...POLICIES, ['passkey', 'First device to open it', 'The first person to open the link confirms with a passkey on their device. This is a Kleym check, not an extra Stellar signing requirement.'] as const]
    : POLICIES
  return (
    <>
      <fieldset className="min-w-0">
        <legend className="sr-only">Who can claim?</legend>
        <div className="grid gap-md sm:grid-cols-2">
          {policies.map(([value, title, detail]) => {
            const unavailable = value === 'email' && !emailAvailable
            return (
              <label key={value} className={`flex cursor-pointer flex-col gap-xs p-md has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-3 has-[:focus-visible]:outline-primary ${choiceStyle(claimPolicy === value)} ${unavailable ? 'cursor-not-allowed opacity-60' : ''}`}>
                <input type="radio" name="claimPolicy" value={value} checked={claimPolicy === value} disabled={unavailable} onChange={() => onClaimPolicy(value)} className="sr-only" />
                <span className="flex flex-wrap items-center justify-between gap-xs font-semibold text-on-surface">
                  {title}
                  {value === 'open' && <span className="text-label-sm text-tertiary">Recommended</span>}
                </span>
                <span className="text-label-md text-on-surface-variant">{unavailable ? 'Not available here.' : detail}</span>
              </label>
            )
          })}
        </div>
      </fieldset>

      {assigning && (
        <SolidCard className="flex flex-col gap-sm">
          <label htmlFor="assigned" className="font-semibold text-on-surface">Paste {claimPolicy === 'email' ? 'their emails' : 'their wallet addresses'}</label>
          <p id="assigned-help" className="text-label-md text-on-surface-variant">
            One {what} per line{labels.length > 0 ? `, in the same order as your ${draft.linkCount} names: ${labels.slice(0, 3).join(', ')}${labels.length > 3 ? '…' : ''}` : ''}.
          </p>
          <textarea id="assigned" name="assigned" rows={5} value={assignedText} onChange={(e) => onAssigned(e.target.value)} spellCheck={false} autoCapitalize="none" autoComplete="off"
            aria-describedby="assigned-help assigned-status" aria-invalid={assignedError ? true : undefined}
            className="rounded-lg border border-outline px-md py-sm font-mono text-label-md text-on-surface" />
          <p id="assigned-status" role={assignedError ? 'alert' : 'status'} className={`break-words text-label-md ${assignedError ? 'text-error' : 'text-on-surface-variant'}`}>
            {assignedError ?? (assignedText.trim() ? `Everyone has ${claimPolicy === 'email' ? 'an email' : 'a wallet address'}. Check them: they cannot change later.` : '')}
          </p>
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-label-md text-primary">Use a spreadsheet file instead</summary>
            {claimPolicy === 'email'
              ? <EmailRecipients count={draft.linkCount} maxLinks={maxLinks} onImport={onEmailImport} onPending={() => onAssigned('')} />
              : <WalletRecipients count={draft.linkCount} maxLinks={maxLinks} onImport={onWalletImport} onPending={() => onAssigned('')} />}
          </details>
        </SolidCard>
      )}

      <ExpiryPicker value={draft.expiresAt} choice={expiryChoice} error={expiryError} onChange={onExpiry} />

      <MoreOptions open={needsAttention}>
        {vesting}
        {claimPolicy !== 'wallet' && (
          <>
            <div className="flex flex-col gap-xs">
              <label htmlFor="receiveAs" className="input-label">Let people receive another currency</label>
              <textarea id="receiveAs" name="receiveAs" rows={2} value={receiveAsRaw} onChange={(e) => onReceiveAs(e.target.value)} placeholder="XLM" spellCheck={false}
                className="rounded-lg border border-outline px-md py-sm font-mono text-label-md text-on-surface" />
              <p className="text-label-md text-on-surface-variant">
                One per line: XLM, or CODE:issuer. They can convert when they claim, at the live price. If nobody is trading it at that moment, they get {draft.assetCode}.
              </p>
              {receiveAsError && <p role="alert" className="text-label-md text-error">{receiveAsError}</p>}
            </div>
            <CheckOption name="allowExchangeDeposit" checked={allowExchangeDeposit} onChange={onAllowExchangeDeposit} title="Allow claiming to an exchange account"
              detail="They enter their exchange deposit address and memo. A wrong memo cannot be undone, and Kleym warns them about it." />
          </>
        )}
        {claimPolicy === 'email' && (
          <CheckOption name="emailReceipts" checked={emailReceipts} onChange={onEmailReceipts} title="Email a receipt when they claim"
            detail="It shows the wallet, amount, time and transaction, never the link. You can download every receipt either way." />
        )}
        {reminderAvailable && claimPolicy !== 'email' && (
          <fieldset className="flex flex-col gap-xs">
            <legend className="input-label">Remind by email</legend>
            <div className="flex flex-wrap gap-md">
              {[14, 7, 3, 1].map((days) => (
                <label key={days} className="flex items-center gap-xs text-label-md text-on-surface">
                  <input type="checkbox" name="reminderDays" className="h-5 w-5" checked={reminderDays.includes(days)}
                    onChange={(e) => onReminderDays(e.target.checked ? [...reminderDays, days] : reminderDays.filter((d) => d !== days))} />
                  {days} {days === 1 ? 'day' : 'days'} before
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </MoreOptions>
    </>
  )
}

function CheckOption({ name, checked, onChange, title, detail }: { name: string; checked: boolean; onChange: (checked: boolean) => void; title: string; detail: string }) {
  return (
    <label className="flex items-start gap-sm">
      <input type="checkbox" name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
      <span className="flex flex-col gap-xs">
        <span className="text-label-md font-semibold text-on-surface">{title}</span>
        <span className="text-label-md text-on-surface-variant">{detail}</span>
      </span>
    </label>
  )
}

/** The four-part bar above every step. */
export function StepProgress({ current, titles }: { current: number; titles: string[] }) {
  return (
    <div>
      <div className="flex justify-between gap-md text-label-md text-on-surface-variant">
        <span>Step {current + 1} of {titles.length}</span>
        <span>{titles[current + 1] ? `Next: ${titles[current + 1]}` : 'Done'}</span>
      </div>
      <div aria-hidden="true" className="mt-sm grid grid-cols-4 gap-xs">
        {titles.map((title, index) => <span key={title} className={`h-1.5 rounded-lg ${index <= current ? 'bg-primary' : 'bg-outline-variant'}`} />)}
      </div>
    </div>
  )
}
