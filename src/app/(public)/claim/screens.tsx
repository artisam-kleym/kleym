'use client'

/**
 * A designed screen for every state in SPEC.md §5.1.
 *
 * VOICE — BRAND.md §8, and it matters more here than anywhere else in the
 * product. The audience may never have used Stellar and did not choose to be
 * here; someone sent them a link. So: no "crypto", "web3", "dApp", "protocol"
 * or "non-custodial" in anything a recipient reads. No exclamation marks —
 * "Claimed", not "Success!". Errors name the fix and say the funds are safe,
 * because the first thing a person fears is that they just lost the money.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { StrKey } from '@stellar/stellar-sdk'
import Decimal from 'decimal.js'
import type { ScheduleEntry } from '@/lib/campaign/tranches'
import { Button, Icon, StellarAddress } from '@/components/ui'
import type { ClaimState } from '@/lib/claim/machine'
import { MEMO_TYPES, checkMemo, type DepositMemo, type MemoType } from '@/lib/stellar/memo'
import { FREIGHTER_APP_LINK, freighterPairingLink } from '@/lib/wallet/phone'

export interface LinkDetails {
  amount: string
  assetCode: string
  senderName: string
  expiresAt: string
  network: string
  /** Who may claim (#79), told before the recipient commits to anything. */
  recipientPublicKey?: string | null
  policy: 'open' | 'code' | 'email' | 'passkey' | 'wallet'
  /** PASSKEY policy: whether a device has already been bound to this link. */
  passkeyBound?: boolean
  /** Receive-as (#74): what the sender lets this recipient convert into. Empty when not offered. */
  receiveAs: ReceiveAsOption[]
  /** Exchange deposit (#75): may this recipient claim to an address plus a memo? */
  exchangeDeposit: boolean
  /** Vesting (D1): the link pays in parts. Empty for a single payout. */
  schedule: ScheduleEntry[]
}

/** Exchange deposit (#75): where the funds go instead of a connected wallet. */
export interface Deposit {
  publicKey: string
  memo: DepositMemo
}

/** What the recipient has typed into the deposit form, kept across a refusal so it comes back pre-filled (#75). */
export interface DepositDraft {
  address: string
  memoType: MemoType
  memoValue: string
}

/** What each policy means for the person reading, in their words. */
export const POLICY_COPY: Record<LinkDetails['policy'], string> = {
  wallet: 'This prize is locked to the assigned wallet. Connect that wallet and approve its claim; a different wallet cannot receive it.',
  open: 'Anyone who has this link can claim it — keep it to yourself.',
  code: 'This link is bound to a claim code the sender gave you separately. You will be asked for it.',
  email: 'Kleym requires a verification code sent to the email assigned to this link. Keep the link private too.',
  passkey: 'This link is bound to a passkey. The first time, you register one on this device; after that only that device can claim.',
}

export interface ReceiveAsOption {
  assetCode: string
  assetIssuer: string | null
}

/** A live quote for the chosen asset, from Kleym's own backend — never a third-party widget. */
export type ReceiveAsQuote =
  | { status: 'loading' }
  | { status: 'quoted'; destAmount: string; destMin: string }
  | { status: 'unavailable'; detail: string }

function Centred({ children }: { children: ReactNode }) {
  return <div className="claim-state flex flex-col items-center gap-md text-center">{children}</div>
}

/**
 * A spinner that says what it is waiting for.
 *
 * `role="status"` so a screen reader is told the page changed — the visual
 * spinner is invisible to one, and these states can last several seconds.
 */
function Waiting({ heading, detail }: { heading: string; detail?: string }) {
  return (
    <Centred>
      <div
        aria-hidden="true"
        className="motion-safe:animate-spin h-8 w-8 rounded-[50%] border-2 border-outline-variant border-t-primary"
      />
      <p role="status" className="text-headline-sm text-on-surface">
        {heading}
      </p>
      {detail && <p className="text-body-md text-on-surface-variant">{detail}</p>}
    </Centred>
  )
}

/** The amount, as the one thing the recipient is actually here for. */
function Amount({ amount, assetCode }: { amount: string; assetCode: string }) {
  return (
    <p className="claim-amount flex items-baseline justify-center gap-2">
      <span className="text-display-lg text-primary">{amount}</span>
      <span className="text-headline-md text-on-surface-variant">{assetCode}</span>
    </p>
  )
}

/** Sum of amount strings, in Decimal (AGENT.md §4.1). */
function sumOf(amounts: string[]): string {
  return amounts.reduce((sum, amount) => sum.plus(amount), new Decimal(0)).toFixed()
}

/** Vesting (D1): what this link can claim right now. */
function unlockedAmount(link: LinkDetails): string {
  return sumOf(link.schedule.filter((t) => t.state === 'unlocked').map((t) => t.amount))
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const TRANCHE_STATE_COPY: Record<ScheduleEntry['state'], string> = {
  claimed: 'Claimed',
  unlocked: 'Ready to claim',
  locked: 'Locked',
  expired: 'Returned to sender',
}

/** Vesting (D1): the parts of the prize, when each unlocks and where it stands. */
function Schedule({ link }: { link: LinkDetails }) {
  return (
    <ol className="flex flex-col gap-xs" data-testid="claim-schedule" aria-label="Payment schedule">
      {link.schedule.map((t) => (
        <li key={t.index} data-state={t.state} className="flex flex-wrap items-baseline justify-between gap-x-md text-body-md">
          <span className="text-on-surface">{t.amount} {link.assetCode}</span>
          <span className="text-on-surface-variant">
            {t.state === 'locked' && t.unlockAt ? `Unlocks ${formatDateTime(t.unlockAt)}` : TRANCHE_STATE_COPY[t.state]}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Vesting (D1): what this claim took, and what is still to come on the same link. */
function VestingClaimed({ link, claimed }: { link: LinkDetails; claimed: number[] }) {
  const took = link.schedule.filter((t) => claimed.includes(t.index))
  const later = link.schedule.filter((t) => !claimed.includes(t.index) && (t.state === 'locked' || t.state === 'unlocked'))
  const next = nextUnlock(link.schedule, claimed)
  return (
    <>
      <Amount amount={sumOf(took.map((t) => t.amount))} assetCode={link.assetCode} />
      <p className="text-body-md text-on-surface-variant" data-testid="vesting-claimed">
        {later.length === 0
          ? 'The funds are in your wallet. That was the last part of this prize.'
          : `The funds are in your wallet. ${sumOf(later.map((t) => t.amount))} ${link.assetCode} is still to come${next ? `; the next part unlocks ${formatDateTime(next)}` : ''}. Keep this link and open it again then.`}
      </p>
    </>
  )
}

/** Vesting (D1): the next unlock still ahead, or null. */
function nextUnlock(schedule: ScheduleEntry[], excluding: number[] = []): string | null {
  return schedule
    .filter((t) => t.state === 'locked' && t.unlockAt && !excluding.includes(t.index))
    .map((t) => t.unlockAt!)
    .sort()[0] ?? null
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

/** A deadline needs its time and zone: "until December 29" is wrong for most of that day. */
function formatDeadline(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
}

function MobilePairing({ uri, network, phoneBrowser, onCancel }: { uri: string; network: string; phoneBrowser: boolean; onCancel?: () => void }) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const appLink = freighterPairingLink(uri)
  return <div className="flex flex-col gap-md">
    <h2 className="text-headline-sm text-on-surface">Connect Varial Wallet on your phone</h2>
    <p className="text-body-md text-on-surface-variant">Select {network === 'testnet' ? 'Testnet' : 'Mainnet'} in Varial Wallet, approve the connection, then return to this tab to review where your funds will go.</p>
    {phoneBrowser && <a href={appLink} rel="noreferrer" data-testid="open-freighter"
      className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-3 font-mono text-label-md font-semibold text-action-on hover:bg-action-hover">
      Open Varial Wallet
    </a>}
    {phoneBrowser && <p className="text-body-md text-on-surface-variant">If Varial Wallet did not open automatically, tap Open Varial Wallet.</p>}
    <details open={!phoneBrowser} className="text-body-md text-on-surface-variant">
      <summary className="min-h-11 cursor-pointer py-sm">{phoneBrowser ? 'Varial Wallet did not open?' : 'Connect on another device'}</summary>
      <p className="my-sm">If Varial Wallet is not installed, install it first. Otherwise copy the code, open Varial Wallet’s QR scanner and paste it there.</p>
    <label className="text-label-md" htmlFor="wallet-pairing">Wallet connection code</label>
    <textarea id="wallet-pairing" readOnly value={uri} rows={3} className="w-full break-all rounded-lg border border-outline-variant bg-surface-container-low p-md font-mono text-label-sm" />
    <Button variant="claim" onClick={async () => {
      try { await navigator.clipboard.writeText(uri); setCopied(true); setCopyError(false) }
      catch { setCopyError(true) }
    }}>{copied ? 'Copied' : 'Copy connection code'}</Button>
    {copyError && <p role="alert">Select and copy the code manually.</p>}
    </details>
    <p className="text-body-md text-on-surface-variant">Keep this tab open. This connects your wallet; it does not send funds.</p>
    <Button variant="secondary" onClick={onCancel}>Cancel connection</Button>
  </div>
}

export function ClaimScreen({
  state,
  link,
  error,
  txHash,
  network,
  claimedAt,
  claimedBy,
  onConnect,
  onConnectMobile,
  phoneBrowser = false,
  lanternWallet = false,
  mobileApprovalPending = false,
  pairingUri = null,
  onCancelPairing,
  connectedRecipient = null,
  walletNotice = null,
  walletNetworkProblem = null,
  onClaim,
  onRetry,
  otpError,
  onVerifyOtp,
  onResendOtp,
  codeError = null,
  onVerifyCode,
  passkeyError = null,
  onPasskey,
  receiveAs = null,
  quote = null,
  onReceiveAs,
  delivered = null,
  onDeposit,
  depositDraft = null,
  onDepositDraft,
  lookupFederation,
  depositMade = null,
  claimedTranches = null,
  onTypedAddress,
  typedRestore = null,
  typedMade = null,
}: {
  state: ClaimState
  link: LinkDetails | null
  error: string | null
  txHash: string | null
  network: string
  claimedAt: string | null
  claimedBy: string | null
  onConnect: () => void
  onConnectMobile?: () => void
  phoneBrowser?: boolean
  lanternWallet?: boolean
  mobileApprovalPending?: boolean
  pairingUri?: string | null
  onCancelPairing?: () => void
  connectedRecipient?: string | null
  /** Desktop wallet changes since connecting (#151). */
  walletNotice?: string | null
  /** The wallet is on another network: Claim stays disabled until it is switched back. */
  walletNetworkProblem?: string | null
  onClaim?: () => void
  onRetry: () => void
  otpError: string | null
  onVerifyOtp: (code: string) => void
  onResendOtp: () => void
  /** CODE policy (#79). */
  codeError?: string | null
  onVerifyCode?: (code: string) => void
  /** PASSKEY policy (#79). */
  passkeyError?: string | null
  onPasskey?: () => void
  /** Vesting (D1): the tranches the claim just took. */
  claimedTranches?: number[] | null
  /** Receive-as (#74): the asset chosen, null for the one the sender sent. */
  receiveAs?: ReceiveAsOption | null
  quote?: ReceiveAsQuote | null
  onReceiveAs?: (option: ReceiveAsOption | null) => void
  /** What TX2 actually delivered when converting, for the success screen. */
  delivered?: { assetCode: string; destAmount: string; destMin: string } | null
  /** Exchange deposit (#75): claim to this address with this memo instead of a wallet. */
  onDeposit?: (deposit: Deposit) => void
  /** The form as last typed; present after a refusal, so the panel re-opens filled in. */
  depositDraft?: DepositDraft | null
  onDepositDraft?: (draft: DepositDraft) => void
  /** Resolves `name*domain` through Kleym's server. */
  lookupFederation?: (address: string) => Promise<{ accountId: string; memo: DepositMemo | null }>
  /** The deposit that was made, for the success screen. */
  depositMade?: Deposit | null
  /** Typed address (#163): claim to this account without a wallet. Offered on open and claim-code links. */
  onTypedAddress?: (publicKey: string) => void
  /** The address last typed; present after a refusal, so the panel re-opens with it. */
  typedRestore?: string | null
  /** The typed address the claim was paid to, for the success screen. */
  typedMade?: string | null
}) {
  const usePhoneFreighter = phoneBrowser && !lanternWallet
  switch (state) {
    case 'loading':
      return <Waiting heading="Resolving the link" />

    case 'invalid':
      return (
        <Centred>
          <Icon name="warning" size={32} className="text-on-surface-variant" />
          <p className="text-headline-sm text-on-surface">This link is not valid</p>
          <p className="text-body-md text-on-surface-variant">
            It may have been mistyped, already used, or passed its expiry date. Ask
            whoever sent it for a new one.
          </p>
        </Centred>
      )

    case 'email_only':
      return (
        <Centred>
          <Icon name="warning" size={32} className="text-on-surface-variant" />
          <p className="text-headline-sm text-on-surface">Recipient email setup is incomplete</p>
          <p className="text-body-md text-on-surface-variant" data-testid="email-only">
            This link requires email verification but has no assigned email. Ask the campaign creator to
            check its setup. Requesting a code cannot fix a missing assignment.
          </p>
        </Centred>
      )

    case 'ready':
      return (
        <div className="flex flex-col gap-lg">
          <Centred>
            <p className="text-body-md text-on-surface-variant">
              {link?.senderName ? `${link.senderName} sent you` : 'You have received'}
            </p>
            {link && <Amount amount={link.amount} assetCode={link.assetCode} />}
            {link && link.schedule.length > 0 && (
              <p className="text-body-md text-on-surface-variant">Paid in {link.schedule.length} parts. Each part can be claimed once it unlocks.</p>
            )}
          </Centred>

          {link && link.schedule.length > 0 && <Schedule link={link} />}
          {link && link.schedule.length > 0 && !link.schedule.some((t) => t.state === 'unlocked') && (
            <p role="status" className="text-center text-body-md text-on-surface" data-testid="claim-locked">
              Nothing has unlocked yet.{nextUnlock(link.schedule) ? ` The next part unlocks ${formatDateTime(nextUnlock(link.schedule)!)}.` : ''} Keep this link and open it again then.
            </p>
          )}

          {error && (
            // A refused deposit address or memo lands back here with the reason (#75).
            <p role="alert" className="text-center text-body-md text-error" data-testid="ready-error">
              Your funds are untouched. {error}
            </p>
          )}

          {link && (
            <p className="text-center text-body-md text-on-surface-variant" data-testid="claim-policy" data-policy={link.policy}>
              {POLICY_COPY[link.policy]}
              {link.policy === 'wallet' && link.recipientPublicKey && <span className="mt-sm block break-all font-mono" data-testid="assigned-wallet">Assigned wallet: {link.recipientPublicKey}</span>}
            </p>
          )}

          {link && link.receiveAs.length > 0 && onReceiveAs && (
            <ReceiveAsChooser link={link} chosen={receiveAs ?? null} quote={quote ?? null} onChoose={onReceiveAs} />
          )}

          {connectedRecipient && (phoneBrowser || lanternWallet) && <p role="status" className="text-center text-body-md text-on-surface" data-testid="phone-connected">
            {lanternWallet ? 'Lantern' : 'Varial Wallet'} connected. Your funds have not been claimed yet. Review the destination below, then tap Claim. {lanternWallet ? 'If approval is needed, review it inside Lantern.' : 'If approval is needed, Varial Wallet will open again.'}
          </p>}
          {connectedRecipient && walletNotice && <p role="status" className="text-center text-body-md text-on-surface" data-testid="wallet-notice">{walletNotice}</p>}
          {connectedRecipient && <p className="break-all text-center font-mono text-label-sm text-on-surface-variant" data-testid="claim-destination">Destination: <span title={connectedRecipient}>{connectedRecipient.slice(0, 6)}…{connectedRecipient.slice(-6)}</span></p>}
          {connectedRecipient && walletNetworkProblem && <p role="alert" className="text-center text-body-md text-error" data-testid="wallet-network-problem">{walletNetworkProblem}</p>}
          {(connectedRecipient || !usePhoneFreighter) && <Button
            variant="claim"
            onClick={connectedRecipient ? onClaim : onConnect}
            data-testid="claim-connect"
            className="w-full"
            // Not while a price is still being fetched: the button commits to what is shown.
            disabled={quote?.status === 'loading' || (!!connectedRecipient && !!walletNetworkProblem) ||
              // Vesting (D1): nothing to claim until a part unlocks; the server refuses it too.
              (!!link && link.schedule.length > 0 && !link.schedule.some((t) => t.state === 'unlocked'))}
          >
            {connectedRecipient ? `Claim ${link ? (link.schedule.length ? unlockedAmount(link) : link.amount) : ''} ${link?.assetCode ?? ''}` : lanternWallet ? 'Connect Lantern' : 'Connect Varial Wallet'}
          </Button>}
          {connectedRecipient && <Button variant="secondary" onClick={usePhoneFreighter ? onConnectMobile : onConnect}>Change wallet</Button>}
          {usePhoneFreighter && !connectedRecipient && <Button variant="claim" onClick={onConnectMobile} disabled={!onConnectMobile} data-testid="claim-connect-mobile">Connect Varial Wallet on phone</Button>}
          {usePhoneFreighter && !onConnectMobile && !connectedRecipient && <p role="alert" className="text-body-md text-error">Phone wallet connections are unavailable here. Ask the sender to check Kleym’s phone connection setup.</p>}

          {link && (link.policy === 'open' || link.policy === 'code') && onTypedAddress && !connectedRecipient && (
            <TypedAddressForm
              link={link}
              onTypedAddress={onTypedAddress}
              restore={typedRestore ?? null}
              disabled={quote?.status === 'loading' || (link.schedule.length > 0 && !link.schedule.some((t) => t.state === 'unlocked'))}
            />
          )}

          {link?.exchangeDeposit && onDeposit && (
            <DepositForm
              link={link}
              onDeposit={onDeposit}
              draft={depositDraft}
              onDraft={onDepositDraft}
              lookupFederation={lookupFederation}
              quoteLoading={quote?.status === 'loading'}
            />
          )}

          {/*
            BRAND.md §5.2. The panel exists because "connect a wallet" is where
            someone new stops — the fear is that this will cost them something.
          */}
          <div className="rounded-lg border border-outline-variant bg-surface-container-low p-md">
            <p className="text-label-md font-semibold text-on-surface">New to Stellar?</p>
            <p className="mt-1 text-body-md text-on-surface-variant">
              You need a Stellar wallet to receive this. We cover the account setup and
              the network fees, so claiming costs you nothing.
            </p>
          </div>

          {/*
            * SPEC.md §12: a link is a bearer instrument. The person who most
            * needs to know that is the one holding it, on the screen where
            * they are deciding whether to claim now or forward it to someone.
            */}
          {link?.policy === 'open' && (
            <p className="text-center text-body-md text-on-surface-variant">
              Anyone who has this link can claim it. Claim it now rather than passing it on.
            </p>
          )}

          {link && (
            <p className="text-center font-mono text-label-sm text-on-surface-variant">
              Available until {formatDeadline(link.expiresAt)}
            </p>
          )}
        </div>
      )

    case 'otp_required':
      return <OtpPanel error={otpError} onVerify={onVerifyOtp} onResend={onResendOtp} />

    case 'code_required':
      return <CodePanel error={codeError} onVerify={onVerifyCode ?? (() => undefined)} />

    case 'passkey_required':
      return <PasskeyPanel error={passkeyError} bound={link?.passkeyBound === true} onPasskey={onPasskey ?? (() => undefined)} />

    case 'wallet_connecting':
      if (pairingUri && !lanternWallet) return <MobilePairing uri={pairingUri} network={network} phoneBrowser={usePhoneFreighter} onCancel={onCancelPairing} />
      return <div className="flex flex-col gap-md"><Waiting heading="Waiting for your wallet" detail="Choose an account to continue." />{onCancelPairing && <Button variant="secondary" onClick={onCancelPairing}>Cancel connection</Button>}</div>

    case 'materialising':
      return <Waiting heading="Setting up your claim" detail="This takes a few seconds." />

    case 'awaiting_ledger':
      return (
        <Waiting
          heading="Almost there"
          detail="Stellar needs a few seconds to record the first step before the transfer can go through."
        />
      )

    case 'preparing':
      return <Waiting heading="Building your claim" />

    case 'awaiting_signature':
      if (usePhoneFreighter && mobileApprovalPending) return <div className="flex flex-col gap-md">
        <Waiting heading="Approve your claim in Varial Wallet" detail="Review and approve the transaction in Varial Wallet, then return to this tab for confirmation." />
        <a href={FREIGHTER_APP_LINK} rel="noreferrer" data-testid="open-freighter-approval"
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 py-3 font-mono text-label-md font-semibold text-action-on hover:bg-action-hover">
          Open Varial Wallet to approve
        </a>
        <p className="text-body-md text-on-surface-variant">Keep this tab open. This button reopens your wallet; it does not send another claim request.</p>
      </div>
      return <Waiting heading={lanternWallet ? 'Approve your claim in Lantern' : 'Confirm in Varial Wallet'} detail="Review the destination and amount before approving. Kleym will check the ledger after submission." />

    case 'submitting':
      return <Waiting heading="Sending to Stellar" />

    case 'claimed_success':
      return (
        <div className="flex flex-col gap-lg">
          <Centred>
            <Icon name="check_circle" size={32} filled className="text-secondary" />
            <p className="text-headline-sm text-on-surface">Claimed</p>
            {typedMade && (
              <p className="break-all text-body-md text-on-surface-variant" data-testid="typed-made">
                Sent to <span className="font-mono text-on-surface">{typedMade}</span>, the address you typed.
              </p>
            )}
            {depositMade && (
              <p className="text-body-md text-on-surface-variant" data-testid="deposit-made">
                Sent to <span className="font-mono text-on-surface">{depositMade.publicKey.slice(0, 8)}…</span> with memo{' '}
                <span className="font-mono text-on-surface">{depositMade.memo.value}</span> ({depositMade.memo.type}). The
                exchange credits it from that memo — allow a few minutes.
              </p>
            )}
            {delivered ? (
              <>
                <Amount amount={`≥ ${delivered.destMin}`} assetCode={delivered.assetCode} />
                <p className="text-body-md text-on-surface-variant">
                  {link ? `${link.amount} ${link.assetCode} was converted on the way — at least ${delivered.destMin} ${delivered.assetCode} is in your wallet; the exact figure is in the transaction.` : 'The funds are in your wallet.'}
                </p>
              </>
            ) : link && link.schedule.length > 0 && claimedTranches?.length ? (
              <VestingClaimed link={link} claimed={claimedTranches} />
            ) : (
              <>
                {link && <Amount amount={link.amount} assetCode={link.assetCode} />}
                <p className="text-body-md text-on-surface-variant">
                  The funds are in your wallet.
                </p>
              </>
            )}
          </Centred>

          {txHash && (
            <div className="flex flex-col gap-xs">
              <p className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">
                Transaction
              </p>
              <a
                href={`https://stellar.expert/explorer/${network === 'public' ? 'public' : 'testnet'}/tx/${txHash}`}
                target="_blank"
                rel="noreferrer noopener"
                className="break-all font-mono text-label-md text-primary underline"
                data-testid="explorer-link"
              >
                {txHash}
              </a>
            </div>
          )}
        </div>
      )

    case 'already_claimed':
      return (
        <Centred>
          <Icon name="check_circle" size={32} className="text-on-surface-variant" />
          <p className="text-headline-sm text-on-surface">Already claimed</p>
          <p className="text-body-md text-on-surface-variant">
            {claimedAt ? `Claimed on ${formatDate(claimedAt)}.` : 'This link has already been used.'}
          </p>
          {claimedBy && (
            <p className="font-mono text-label-md text-on-surface-variant">
              <StellarAddress value={claimedBy} />
            </p>
          )}
        </Centred>
      )

    case 'expired':
      return (
        <Centred>
          <Icon name="history" size={32} className="text-on-surface-variant" />
          <p className="text-headline-sm text-on-surface">This link has expired</p>
          <p className="text-body-md text-on-surface-variant">
            {link?.expiresAt
              ? `It expired on ${formatDeadline(link.expiresAt)}, and the sender can take the funds back.`
              : 'The sender can take the funds back.'}{' '}
            Ask them for a new link.
          </p>
        </Centred>
      )

    case 'failed':
      return (
        <Centred>
          <Icon name="warning" size={32} className="text-error" />
          <p className="text-headline-sm text-on-surface">That did not go through</p>
          {/*
            The first thing a person fears is that the money is gone. Say it is
            not, before explaining anything else.
          */}
          <p className="text-body-md text-on-surface-variant">
            Your funds are untouched. {error ?? 'Something went wrong on the way to Stellar.'}
          </p>
          <Button onClick={onRetry} data-testid="claim-retry">
            Try again
          </Button>
        </Centred>
      )
  }
}

/** An address in groups of four, so a person can check it character by character. */
function groupsOf4(address: string): string {
  return address.replace(/(.{4})/g, '$1 ').trim()
}

/**
 * Typed address (#163, SOW feature 9). For a recipient with a Stellar account
 * but no wallet in this browser: they type the address, see it in full, and
 * confirm it before anything is sent. Kleym then checks on the ledger that
 * the account exists and already accepts the asset, because nothing in the
 * claim may need its signature, and refuses in words if it does not.
 */
function TypedAddressForm({ link, onTypedAddress, restore, disabled }: {
  link: LinkDetails
  onTypedAddress: (publicKey: string) => void
  /** The address refused last time, so the panel re-opens with it. */
  restore: string | null
  disabled: boolean
}) {
  const [open, setOpen] = useState(restore !== null)
  const [address, setAddress] = useState(restore ?? '')
  const [step, setStep] = useState<'type' | 'confirm'>('type')
  const [confirmed, setConfirmed] = useState(false)
  // The shape error waits for the recipient to leave the field or ask to review, not every keystroke.
  const [touched, setTouched] = useState(false)
  const confirmHeading = useRef<HTMLParagraphElement>(null)
  const trimmed = address.trim()
  const valid = StrKey.isValidEd25519PublicKey(trimmed)
  const amount = link.schedule.length ? unlockedAmount(link) : link.amount
  const showError = touched && trimmed.length > 0 && !valid
  useEffect(() => { if (step === 'confirm') confirmHeading.current?.focus() }, [step])

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} data-testid="typed-open"
        className="min-h-11 text-center font-mono text-label-md text-primary underline-offset-4 hover:underline">
        No wallet here? Type your Stellar address instead
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-md rounded-lg border border-outline-variant bg-surface-container-low p-md" data-testid="typed-form">
      <p className="text-label-md font-semibold text-on-surface">Claim to a Stellar address</p>
      <p className="text-body-md text-on-surface-variant">
        For an account that already accepts {link.assetCode}. Kleym checks the account on Stellar before anything is sent, and you do not sign anything.
        A claim cannot be undone, so check the address carefully.
      </p>
      {step === 'type' ? (
        <>
          <label className="flex flex-col gap-xs">
            <span className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Your Stellar address</span>
            <input value={address} onChange={(e) => { setAddress(e.target.value); setConfirmed(false) }} onBlur={() => setTouched(true)} placeholder="G…" spellCheck={false}
              autoComplete="off" autoCapitalize="characters" data-testid="typed-address" aria-invalid={showError} aria-describedby={showError ? 'typed-address-error' : undefined}
              className="min-h-11 rounded-lg border border-outline bg-surface px-3 font-mono text-label-md text-on-surface" />
          </label>
          {showError && (
            <p id="typed-address-error" role="alert" className="text-label-sm text-error">That is not a Stellar address. It starts with G and has 56 characters.</p>
          )}
          <Button variant="secondary" onClick={() => { setTouched(true); if (valid) setStep('confirm') }} disabled={trimmed.length === 0} data-testid="typed-review">Review this address</Button>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-xs">
            <p ref={confirmHeading} tabIndex={-1} className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Confirm this address</p>
            <p className="break-words rounded-lg border border-outline bg-surface p-sm font-mono text-label-md text-on-surface" data-testid="typed-full" data-address={trimmed}>
              {groupsOf4(trimmed)}
            </p>
          </div>
          <label className="flex items-start gap-sm text-body-md text-on-surface">
            <input type="checkbox" className="mt-1 h-5 w-5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="typed-confirm" />
            <span>I checked every character. This is my account, and it already accepts {link.assetCode} (it has a {link.assetCode} trustline).</span>
          </label>
          {link.receiveAs.length > 0 && (
            <p className="text-body-md text-on-surface-variant" data-testid="typed-as-sent">A typed address receives {link.assetCode}, as sent. To receive another currency, connect a wallet instead.</p>
          )}
          <Button variant="claim" className="w-full" onClick={() => onTypedAddress(trimmed)} disabled={!confirmed || disabled} data-testid="typed-claim">
            Claim {amount} {link.assetCode} to this address
          </Button>
          <Button variant="tertiary" onClick={() => { setStep('type'); setConfirmed(false) }}>Change the address</Button>
        </>
      )}
    </div>
  )
}

/**
 * Exchange deposit (#75). Address plus memo instead of a wallet, with the
 * memo checked as it is typed and an unmissable statement — before the
 * irreversible step — that a wrong memo cannot be recovered by anyone.
 */
function DepositForm({
  link,
  onDeposit,
  draft = null,
  onDraft,
  lookupFederation,
  quoteLoading = false,
}: {
  link: LinkDetails
  onDeposit: (deposit: Deposit) => void
  /** Re-opened and pre-filled from this after a refusal, so nothing typed is lost. */
  draft?: DepositDraft | null
  onDraft?: (draft: DepositDraft) => void
  lookupFederation?: (address: string) => Promise<{ accountId: string; memo: DepositMemo | null }>
  /** A receive-as price still being fetched: committing now would send the asset as sent. */
  quoteLoading?: boolean
}) {
  const [open, setOpen] = useState(draft !== null)
  const [address, setAddress] = useState(draft?.address ?? '')
  const [memoType, setMemoType] = useState<MemoType>(draft?.memoType ?? 'id')
  const [memoValue, setMemoValue] = useState(draft?.memoValue ?? '')
  /*
   * A lookup result belongs to the address it was asked for. The address it
   * answers is kept with it, so a result that lands after the field was
   * edited is never attached to a different name — the form would show
   * `bob*ex.com` while paying alice's account with alice's memo, irreversibly.
   */
  const [lookup, setLookup] = useState<
    { status: 'idle' } | { status: 'busy'; address: string } | { status: 'error'; address: string; detail: string } | { status: 'done'; address: string; accountId: string }
  >({ status: 'idle' })
  const [confirmed, setConfirmed] = useState(false)

  const trimmed = address.trim()
  const isFederation = trimmed.includes('*')
  const resolved = lookup.status === 'done' && lookup.address === trimmed ? lookup.accountId : null
  const publicKey = isFederation ? (resolved ?? '') : trimmed
  const addressOk = StrKey.isValidEd25519PublicKey(publicKey)
  const memoCheck = checkMemo({ type: memoType, value: memoValue })
  const ready = addressOk && memoCheck.ok && confirmed

  // Reported as typed, so a refusal can bring the form back exactly as it was.
  useEffect(() => {
    onDraft?.({ address, memoType, memoValue })
  }, [address, memoType, memoValue, onDraft])

  // The address as it is NOW, for a lookup that resolves after an edit.
  const addressRef = useRef(address)
  useEffect(() => {
    addressRef.current = address
  }, [address])

  async function resolveFederation() {
    if (!lookupFederation) return
    const asked = trimmed
    setLookup({ status: 'busy', address: asked })
    try {
      const result = await lookupFederation(asked)
      setLookup({ status: 'done', address: asked, accountId: result.accountId })
      // The memo the exchange named goes with ITS address only: compared
      // against the field as it is AFTER the await, not a value captured
      // before it — through a ref, since a state updater must stay pure.
      if (result.memo && addressRef.current.trim() === asked) {
        setMemoType(result.memo.type)
        setMemoValue(result.memo.value)
      }
    } catch (caught) {
      setLookup({ status: 'error', address: asked, detail: caught instanceof Error ? caught.message : 'That address could not be looked up.' })
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="deposit-open"
        className="min-h-11 text-center font-mono text-label-md text-primary underline-offset-4 hover:underline"
      >
        Send to an exchange or custodian account instead
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-md rounded-lg border border-outline-variant bg-surface-container-low p-md" data-testid="deposit-form">
      <p className="text-label-md font-semibold text-on-surface">Send to an exchange or custodian</p>
      <p className="text-body-md text-on-surface-variant">
        Use the {link.assetCode} deposit address <em>and</em> the memo your exchange shows you. The exchange keeps one
        shared account and tells deposits apart by the memo alone.
      </p>

      <label className="flex flex-col gap-xs">
        <span className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Deposit address</span>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="G… or name*exchange.com"
          spellCheck={false}
          autoComplete="off"
          data-testid="deposit-address"
          className="min-h-11 rounded-lg border border-outline bg-surface px-3 font-mono text-label-md text-on-surface"
        />
      </label>
      {isFederation && lookupFederation && (
        <div className="flex flex-wrap items-center gap-sm">
          <Button variant="secondary" onClick={() => void resolveFederation()} disabled={lookup.status === 'busy'}>
            {lookup.status === 'busy' ? 'Looking up…' : 'Look up address'}
          </Button>
          {resolved && (
            <span className="font-mono text-label-sm text-on-surface-variant">→ {resolved.slice(0, 8)}…{resolved.slice(-4)}</span>
          )}
          {lookup.status === 'error' && lookup.address === trimmed && <span role="alert" className="text-label-sm text-error">{lookup.detail}</span>}
        </div>
      )}
      {trimmed.length > 0 && !isFederation && !addressOk && (
        <p role="alert" className="text-label-sm text-error">That is not a Stellar address (G…) or a federation address (name*domain).</p>
      )}

      <div className="grid grid-cols-[auto_1fr] gap-sm">
        <label className="flex flex-col gap-xs">
          <span className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Memo type</span>
          <select
            value={memoType}
            onChange={(e) => setMemoType(e.target.value as MemoType)}
            data-testid="deposit-memo-type"
            className="min-h-11 rounded-lg border border-outline bg-surface px-3 font-mono text-label-md text-on-surface"
          >
            {MEMO_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-xs">
          <span className="font-mono text-label-sm uppercase tracking-wider text-on-surface-variant">Memo</span>
          <input
            value={memoValue}
            onChange={(e) => setMemoValue(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            data-testid="deposit-memo"
            className="min-h-11 rounded-lg border border-outline bg-surface px-3 font-mono text-label-md text-on-surface"
          />
        </label>
      </div>
      {memoValue.length > 0 && !memoCheck.ok && (
        <p role="alert" className="text-label-sm text-error" data-testid="deposit-memo-error">{memoCheck.detail}</p>
      )}

      {/* BRAND.md §5.7: a warning panel is reserved for the irreversible. This is it. */}
      <div role="alert" className="rounded-lg border border-error-container bg-error-container/30 p-md">
        <div className="flex gap-sm">
          <Icon name="warning" size={20} filled className="shrink-0 text-error" />
          <div>
            <p className="text-body-md font-bold text-on-surface">A wrong memo cannot be undone</p>
            <p className="mt-1 text-body-md text-on-surface-variant">
              The funds go into the exchange’s shared account and are credited from the memo alone. If the memo is
              wrong or missing, <span className="font-semibold text-on-surface">no one — not Kleym, not the sender — can get them back.</span>{' '}
              Copy both from your exchange’s deposit page and check them character by character.
            </p>
          </div>
        </div>
      </div>
      <label className="flex items-start gap-sm text-body-md text-on-surface">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          data-testid="deposit-confirm"
          className="mt-1 h-5 w-5"
        />
        <span>I have checked the address and the memo against my exchange’s {link.assetCode} deposit page.</span>
      </label>

      <Button
        variant="claim"
        className="w-full"
        // Not while a price is loading, for the same reason as the wallet button:
        // the flow commits to the conversion shown, and none is shown yet.
        disabled={!ready || quoteLoading}
        onClick={() => memoCheck.ok && onDeposit({ publicKey, memo: memoCheck.memo })}
        data-testid="deposit-claim"
      >
        Send to this address
      </Button>
    </div>
  )
}

/**
 * CODE policy (#79): the thirteen-character claim code the sender handed over
 * separately. Five attempts then a fifteen-minute lock, server-side.
 */
function CodePanel({ error, onVerify }: { error: string | null; onVerify: (code: string) => void }) {
  const [code, setCode] = useState('')
  const cleaned = code.toUpperCase().replace(/[-\s]/g, '')
  const complete = cleaned.length === 13

  return (
    <form
      className="flex flex-col items-center gap-md text-center"
      onSubmit={(event) => {
        event.preventDefault()
        if (complete) onVerify(cleaned)
      }}
    >
      <p className="text-headline-sm text-on-surface">Enter your claim code</p>
      <p className="text-body-md text-on-surface-variant">
        The sender gave you a thirteen-character code separately from this link. It confirms the link reached the
        person it was meant for.
      </p>
      <label className="sr-only" htmlFor="claim-code">Claim code</label>
      <input
        id="claim-code"
        name="claim-code"
        value={code}
        onChange={(event) => setCode(event.target.value.slice(0, 20))}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'claim-code-error' : undefined}
        data-testid="claim-code"
        className="w-72 rounded-lg border border-outline-variant bg-surface px-md py-sm text-center font-mono text-headline-sm tracking-[0.2em] text-on-surface"
      />
      {error && (
        <p id="claim-code-error" role="alert" className="text-body-md text-error">{error}</p>
      )}
      <Button type="submit" disabled={!complete}>Continue</Button>
    </form>
  )
}

/**
 * PASSKEY policy (#79): register on first claim, use the same device after.
 * The browser's WebAuthn prompt does the work; this explains what it is for.
 */
function PasskeyPanel({ error, bound, onPasskey }: { error: string | null; bound: boolean; onPasskey: () => void }) {
  return (
    <Centred>
      <p className="text-headline-sm text-on-surface">{bound ? 'Use your passkey' : 'Register a passkey to claim'}</p>
      <p className="text-body-md text-on-surface-variant">
        {bound
          ? 'This link is bound to the passkey registered when it was first opened. Use that device to continue.'
          : 'This link will be bound to a passkey on this device — a fingerprint, face or PIN. After that, only this device can claim it, so a copy of the link is useless to anyone else.'}
      </p>
      {error && <p role="alert" className="text-body-md text-error">{error}</p>}
      <Button onClick={onPasskey} data-testid="claim-passkey">{bound ? 'Continue with passkey' : 'Register passkey'}</Button>
    </Centred>
  )
}

/**
 * Receive-as (#74). The recipient picks what to receive; the price comes from
 * Kleym, is shown with the floor the claim is held to, and when there is no
 * market the original asset is what they get — said plainly, not hidden.
 */
function ReceiveAsChooser({
  link,
  chosen,
  quote,
  onChoose,
}: {
  link: LinkDetails
  chosen: ReceiveAsOption | null
  quote: ReceiveAsQuote | null
  onChoose: (option: ReceiveAsOption | null) => void
}) {
  const key = (o: ReceiveAsOption | null) => (o ? `${o.assetCode}:${o.assetIssuer ?? ''}` : '')
  // Two issuers of the same code must not both read as "USDC": name the issuer when codes collide.
  const label = (o: ReceiveAsOption) => {
    const collides = link.receiveAs.filter((other) => other.assetCode === o.assetCode).length > 1
    return collides && o.assetIssuer ? `${o.assetCode} (${o.assetIssuer.slice(0, 4)}…${o.assetIssuer.slice(-4)})` : o.assetCode
  }
  return (
    <div className="flex flex-col gap-xs rounded-lg border border-outline-variant bg-surface-container-low p-md">
      <label htmlFor="receive-as" className="text-label-md font-semibold text-on-surface">
        Receive as
      </label>
      <select
        id="receive-as"
        data-testid="receive-as"
        value={key(chosen)}
        onChange={(e) => onChoose(link.receiveAs.find((o) => key(o) === e.target.value) ?? null)}
        className="min-h-11 rounded-lg border border-outline bg-surface px-3 font-mono text-label-md text-on-surface"
      >
        <option value="">{link.assetCode} — as sent</option>
        {link.receiveAs.map((option) => (
          <option key={key(option)} value={key(option)}>
            {label(option)}
          </option>
        ))}
      </select>
      {chosen && quote?.status === 'loading' && (
        <p role="status" className="text-body-md text-on-surface-variant">Getting a price…</p>
      )}
      {chosen && quote?.status === 'quoted' && (
        <p role="status" className="text-body-md text-on-surface-variant" data-testid="receive-as-quote">
          About <span className="font-mono text-on-surface">{quote.destAmount} {chosen.assetCode}</span> at today’s
          price, and never less than <span className="font-mono text-on-surface">{quote.destMin}</span>. If the price
          moves further than that before the claim lands, it will not go through and you can take {link.assetCode} instead.
        </p>
      )}
      {chosen && quote?.status === 'unavailable' && (
        <p role="status" className="text-body-md text-on-surface-variant">
          {quote.detail} Choose “{link.assetCode} — as sent” to continue.
        </p>
      )}
    </div>
  )
}

/**
 * Six-digit code entry. SPEC.md §6.4, §5.1's `otp_required`.
 *
 * The code is held in component state and never written anywhere else — no
 * URL, no storage, no logging. `inputMode="numeric"` and `autoComplete`
 * `one-time-code` let a phone's keyboard and its OS autofill do the obvious
 * thing, which is the difference between this being a small step and a chore.
 */
function OtpPanel({
  error,
  onVerify,
  onResend,
}: {
  error: string | null
  onVerify: (code: string) => void
  onResend: () => void
}) {
  const [code, setCode] = useState('')
  const complete = /^[0-9]{6}$/.test(code)
  const [busy, setBusy] = useState(false)
  const [requested, setRequested] = useState(false)

  return (
    <form
      className="flex flex-col items-center gap-md text-center"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!complete || busy) return
        setBusy(true)
        try { await onVerify(code) } finally { setBusy(false) }
      }}
    >
      <p className="text-headline-sm text-on-surface">Verify your email to continue</p>
      <p className="text-body-md text-on-surface-variant">
        Request a six-digit code using the button below, then enter it here. Codes are valid for ten minutes.
        We send only to the email assigned by the campaign creator. Check spam too.
      </p>

      <label className="sr-only" htmlFor="otp">
        Six-digit code
      </label>
      <input
        id="otp"
        name="otp"
        value={code}
        onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'otp-error' : undefined}
        className="w-48 rounded-lg border border-outline-variant bg-surface px-md py-sm text-center font-mono text-headline-md tracking-[0.4em] text-on-surface"
      />

      {error && (
        <p id="otp-error" role="alert" className="text-body-md text-error">
          {error}
        </p>
      )}

      <Button type="submit" disabled={!complete || busy}>
        Verify code
      </Button>

      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          if (busy) return
          setBusy(true); setRequested(false); setCode('')
          try { await onResend(); setRequested(true) } finally { setBusy(false) }
        }}
        className="text-label-md text-on-surface-variant underline underline-offset-4"
      >
        Send verification code
      </button>
      {requested && !error && <p role="status" className="text-body-md text-on-surface-variant">If this link has an assigned email, a code has been requested. Allow a moment for delivery and check spam. If none arrives, ask the campaign creator to check email delivery.</p>}
    </form>
  )
}
