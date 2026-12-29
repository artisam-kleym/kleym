'use client'

/**
 * The `/claim` state machine. SPEC.md §5.1.
 *
 * Kept out of the component so the transitions are testable on their own, and
 * so "every state has a designed screen" is checkable against a list rather
 * than against a render tree.
 *
 * The shape follows the two-transaction claim the #1 spike proved (SPEC.md
 * §3.3), which the original issue text predates: there is a wait of roughly one
 * ledger between TX1 and TX2, and a failed TX2 is retryable WITHOUT redoing
 * TX1 — the ephemeral account is already materialised, so restarting from
 * scratch would strand a second set of reserves.
 */
import 'client-only'
import { CLAIM_CONFLICT_TYPE } from './problem-types'

export type ClaimState =
  | 'loading'
  | 'invalid'
  | 'ready'
  | 'otp_required'
  | 'code_required'
  | 'passkey_required'
  /** EMAIL policy (#79) on a link Kleym never emailed: a dead end, said plainly. */
  | 'email_only'
  | 'wallet_connecting'
  | 'preparing'
  | 'materialising'
  | 'awaiting_ledger'
  | 'awaiting_signature'
  | 'submitting'
  | 'claimed_success'
  | 'already_claimed'
  | 'expired'
  | 'failed'

/** Every state SPEC.md §5.1 names, plus the two the two-transaction design adds. */
export const CLAIM_STATES: readonly ClaimState[] = [
  'loading',
  'invalid',
  'ready',
  'otp_required',
  'code_required',
  'passkey_required',
  'email_only',
  'wallet_connecting',
  'preparing',
  'materialising',
  'awaiting_ledger',
  'awaiting_signature',
  'submitting',
  'claimed_success',
  'already_claimed',
  'expired',
  'failed',
] as const

/** What a screen reader hears when the state changes. The state names are for code and tests. */
export const STATE_ANNOUNCEMENT: Record<ClaimState, string> = {
  loading: 'Checking your link',
  invalid: 'This link is not valid',
  ready: 'Ready to claim',
  otp_required: 'Enter the code from your email',
  code_required: 'Enter your claim code',
  passkey_required: 'Confirm with your passkey',
  email_only: 'Recipient email setup is incomplete',
  wallet_connecting: 'Waiting for your wallet',
  preparing: 'Building your claim',
  materialising: 'Setting up your claim',
  awaiting_ledger: 'Almost there',
  awaiting_signature: 'Approve the claim in your wallet',
  submitting: 'Sending to Stellar',
  claimed_success: 'Claimed',
  already_claimed: 'Already claimed',
  expired: 'This link has expired',
  failed: 'That did not go through',
}

/** A claim is on its way: interrupting it could strand the first step's reserves. */
export const IN_FLIGHT_STATES: readonly ClaimState[] = [
  'materialising', 'awaiting_ledger', 'preparing', 'awaiting_signature', 'submitting',
]

/** States from which nothing further happens without a new page load. */
export const TERMINAL_STATES: readonly ClaimState[] = [
  'invalid',
  'email_only',
  'claimed_success',
  'already_claimed',
  'expired',
] as const

export function isTerminal(state: ClaimState): boolean {
  return TERMINAL_STATES.includes(state)
}

/**
 * Where `failed` retries to.
 *
 * NOT `ready`. TX1 has already landed by the time TX2 can fail, and the
 * ephemeral account it created is sponsored by Kleym — restarting the whole
 * flow would materialise a second account and strand the first's reserves
 * (SPEC.md §3.3.2), which Kleym cannot recover. Retry resumes at TX2.
 */
export function retryTarget(materialised: boolean): ClaimState {
  return materialised ? 'preparing' : 'ready'
}

/**
 * Which state a `/api/claims/*` failure means.
 *
 * `resolve` is deliberately uniform — unknown, expired and claimed all answer
 * identically (SPEC.md §6.4), so the page cannot tell them apart up front and
 * shows `invalid`. The specific reason arrives from `prepare`, which the
 * recipient reaches only by acting on the link they hold. That split is the
 * point: a passer-by learns nothing, and the person holding the link is told
 * what happened.
 *
 * The reason is read from problem+json's `type`, never from the `detail`
 * prose. Both sides import the URIs from lib/claim/problem-types.ts, so a
 * rewording on the server cannot silently unwire the expired and
 * already-claimed screens (§5.1: every state has a designed screen).
 */
export function stateFromProblem(status: number, type: string | null): ClaimState {
  if (status === 404) return 'invalid'
  if (status === 409 && type) {
    if (type === CLAIM_CONFLICT_TYPE.expired) return 'expired'
    if (type === CLAIM_CONFLICT_TYPE['already-claimed']) return 'already_claimed'
    // The token lapsed mid-flow (30-minute TTL): ask for the code again
    // rather than landing an emailed recipient on `failed`.
    if (type === CLAIM_CONFLICT_TYPE['otp-required']) return 'otp_required'
    // The claim-policy gates (#79), same shape: a lapsed token asks again.
    if (type === CLAIM_CONFLICT_TYPE['code-required']) return 'code_required'
    if (type === CLAIM_CONFLICT_TYPE['passkey-required']) return 'passkey_required'
    if (type === CLAIM_CONFLICT_TYPE['email-only']) return 'email_only'
  }
  return 'failed'
}

/**
 * Receive-as (#74): the conversion could not be priced or could not be met.
 * Not a failure of the CLAIM — the balance is untouched — so the page drops
 * the conversion and offers the asset the sender actually sent.
 */
export function isConversionRefused(status: number, type: string | null): boolean {
  return status === 409 && (type === CLAIM_CONFLICT_TYPE['no-path'] || type === CLAIM_CONFLICT_TYPE['quote-missed'])
}

/**
 * Exchange deposit (#75): the address or memo was refused before anything
 * was built. Not a failure of the claim — the balance is untouched and TX1
 * may already have landed — so the page drops the deposit and returns to
 * `ready`, where the recipient can correct the address or connect a wallet
 * instead. Retrying the same address would be a dead end.
 */
export function isDepositRefused(status: number, type: string | null): boolean {
  return status === 409 && (type === CLAIM_CONFLICT_TYPE['deposit-unready'] || type === CLAIM_CONFLICT_TYPE.memo)
}

/**
 * Whether a `prepare/claim` refusal means only that TX1 has not reached the
 * ledger yet. §3.3.1 says the boundary is the ledger, not the clock, so the
 * page answers this by asking again rather than by having slept long enough.
 */
export function isNotReady(status: number, type: string | null): boolean {
  return status === 409 && type === CLAIM_CONFLICT_TYPE['not-ready']
}

/**
 * Vesting (D1): nothing on this link has unlocked yet. Not a failure — the
 * server built nothing — so the page returns to `ready` and says when to come
 * back with the same link.
 */
export function isLocked(status: number, type: string | null): boolean {
  return status === 409 && type === CLAIM_CONFLICT_TYPE.locked
}

/**
 * Typed address (#163): the account cannot be paid without a signature (it
 * does not exist, or does not accept the asset), or the link does not allow a
 * typed address. Nothing was built; back to `ready` with the address panel
 * open so the recipient can correct it or connect a wallet.
 */
export function isRecipientRefused(status: number, type: string | null): boolean {
  return status === 409 && type === CLAIM_CONFLICT_TYPE['recipient-unready']
}
