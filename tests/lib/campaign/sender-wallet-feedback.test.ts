import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('client-only', () => ({}))
import { AssetStep } from '@/app/(sender)/campaigns/new/steps'
import { stellarMetadata } from '@/lib/stellar/network'

const base: ComponentProps<typeof AssetStep> = {
  stellar: stellarMetadata('testnet'),
  draft: { network: 'testnet', senderPublicKey: '', assetCode: 'USDC', assetIssuer: '', amountPerLink: '1', name: '' },
  onChange: () => {}, onConnect: () => {}, balances: [], accountExists: null, checking: false,
  receiveAsRaw: '', receiveAsError: null, onReceiveAs: () => {},
  allowExchangeDeposit: false, onAllowExchangeDeposit: () => {}, emailReceipts: false, onEmailReceipts: () => {},
}
const render = (props: { walletError?: string; walletConnecting?: boolean } = {}) =>
  renderToStaticMarkup(createElement(AssetStep, { ...base, ...props }))

describe('sender wallet feedback on the asset step', () => {
  it('shows an actionable connection error beside the funding control', () => {
    const html = render({ walletError: 'Switch Varial Wallet to Testnet, then try again.' })
    expect(html).toContain('role="alert"')
    expect(html).toContain('Switch Varial Wallet to Testnet, then try again.')
  })
  it('makes a pending connection visible and prevents repeat clicks', () => {
    const html = render({ walletConnecting: true })
    expect(html).toContain('Connecting wallet')
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-busy="true"|<button[^>]*aria-busy="true"[^>]*disabled/)
  })
  it('keeps manual address entry and a quiet initial state', () => {
    const html = render()
    expect(html).toContain('Funding account')
    expect(html).not.toContain('role="alert"')
  })
})
