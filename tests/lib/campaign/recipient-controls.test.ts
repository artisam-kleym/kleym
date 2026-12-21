import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('client-only', () => ({}))
import { WhoStep } from '@/app/(sender)/campaigns/new/steps'

const base: ComponentProps<typeof WhoStep> = {
  draft: { linkCount: 1, expiresAt: '2026-12-01T00:00:00Z', assetCode: 'USDC' },
  claimPolicy: 'open', onClaimPolicy: () => {}, assignedText: '', assignedError: null, onAssigned: () => {}, labels: [],
  onEmailImport: () => {}, onWalletImport: () => {}, maxLinks: 10000,
  expiryChoice: 'custom', expiryError: null, onExpiry: () => {},
  receiveAsRaw: '', receiveAsError: null, onReceiveAs: () => {},
  allowExchangeDeposit: false, onAllowExchangeDeposit: () => {}, emailReceipts: false, onEmailReceipts: () => {},
  reminderDays: [], onReminderDays: () => {},
}
const render = (props: Partial<typeof base> = {}) => renderToStaticMarkup(createElement(WhoStep, { ...base, ...props }))
describe('recipient setup controls', () => {
  it('offers no unavailable reminder action in local-link delivery', () => {
    expect(render()).not.toContain('name="reminderDays"')
  })
  it('does not offer passkey claims, but keeps one a template already chose', () => {
    expect(render()).not.toContain('value="passkey"')
    const html = render({ claimPolicy: 'passkey' })
    expect(html).toContain('value="passkey"')
    expect(html).toContain('not an extra Stellar signing requirement')
  })
  it('keeps historical reminder controls available only for the qualified legacy mode', () => {
    expect(render({ reminderAvailable: true })).toContain('name="reminderDays"')
    expect(render({ reminderAvailable: true, claimPolicy: 'email' })).not.toContain('name="reminderDays"')
  })
  it('keeps More options closed unless something inside needs fixing', () => {
    expect(render()).not.toMatch(/<details open/)
    expect(render({ needsAttention: true })).toMatch(/<details open/)
  })
})
