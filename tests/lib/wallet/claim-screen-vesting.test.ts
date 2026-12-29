/** The claim page for a link paid in parts (D1, #160). */
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { ClaimScreen } from '@/app/(public)/claim/screens'
import type { ScheduleEntry } from '@/lib/campaign/tranches'

const action = vi.fn()
const later = '2027-01-10T00:00:00.000Z'
const link = (schedule: ScheduleEntry[]) => ({ amount: '10', assetCode: 'USDC', senderName: 'Sender', expiresAt: '2027-02-01T00:00:00Z',
  network: 'testnet', policy: 'open' as const, receiveAs: [], exchangeDeposit: false, schedule })
const base: ComponentProps<typeof ClaimScreen> = {
  state: 'ready', link: null, error: null, txHash: null, network: 'testnet', claimedAt: null, claimedBy: null,
  onConnect: action, onClaim: action, onRetry: action, otpError: null, onVerifyOtp: action, onResendOtp: action,
}
const screen = (props: Partial<typeof base>) => renderToStaticMarkup(createElement(ClaimScreen, { ...base, ...props }))

describe('vesting claim page', () => {
  it('before any unlock: shows the schedule and the next unlock, and Claim is disabled', () => {
    const html = screen({ link: link([
      { index: 1, amount: '5', unlockAt: later, state: 'locked' },
      { index: 2, amount: '5', unlockAt: '2027-01-20T00:00:00.000Z', state: 'locked' },
    ]), connectedRecipient: Keypair.random().publicKey() })
    expect(html).toContain('data-testid="claim-schedule"')
    expect(html).toContain('Paid in 2 parts')
    expect(html).toContain('data-testid="claim-locked"')
    expect(html).toMatch(/data-testid="claim-connect"[^>]*disabled=""|disabled=""[^>]*data-testid="claim-connect"/)
  })

  it('with one part unlocked: Claim names only the unlocked amount', () => {
    const html = screen({ link: link([
      { index: 1, amount: '2.5', unlockAt: null, state: 'claimed' },
      { index: 2, amount: '2.5', unlockAt: null, state: 'unlocked' },
      { index: 3, amount: '5', unlockAt: later, state: 'locked' },
    ]), connectedRecipient: Keypair.random().publicKey() })
    expect(html).toContain('Claim 2.5 USDC')
    expect(html).not.toContain('data-testid="claim-locked"')
  })

  it('after a partial claim: says what arrived and what is still to come on the same link', () => {
    const html = screen({ state: 'claimed_success', claimedTranches: [1], link: link([
      { index: 1, amount: '5', unlockAt: null, state: 'unlocked' },
      { index: 2, amount: '5', unlockAt: later, state: 'locked' },
    ]) })
    expect(html).toContain('data-testid="vesting-claimed"')
    expect(html).toContain('5 USDC is still to come')
    expect(html).toContain('open it again')
  })

  it('after the last part: says so', () => {
    const html = screen({ state: 'claimed_success', claimedTranches: [2], link: link([
      { index: 1, amount: '5', unlockAt: null, state: 'claimed' },
      { index: 2, amount: '5', unlockAt: null, state: 'unlocked' },
    ]) })
    expect(html).toContain('That was the last part of this prize.')
  })
})
