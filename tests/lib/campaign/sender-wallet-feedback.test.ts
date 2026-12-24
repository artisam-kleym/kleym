import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('client-only', () => ({}))
import { CheckStep } from '@/app/(sender)/campaigns/new/check-step'
import { computeCost } from '@/lib/campaign/cost'

const ACCOUNT = 'GBV6O3M2T6MEAC452TFCRJIQ7OUDD3GUZR3VXTVSME6WLQDXGFOQQY5A'
const base: ComponentProps<typeof CheckStep> = {
  draft: { senderPublicKey: '', assetCode: 'USDC', assetIssuer: 'I', amountPerLink: '10', linkCount: 4, expiresAt: '2030-01-01T00:00' },
  labels: [], amounts: [], assigned: [], assignedError: null, claimPolicy: 'open', screening: false,
  cost: computeCost({ amountPerLink: '10', linkCount: 4, reservePerLink: '1', maxOpsPerBatch: 90, baseFeeStroops: '100', sponsored: true }),
  affordable: null, balances: [], accountExists: null, checking: false, lookupFailed: false, onRetryBalance: () => {},
  fixedAccount: false, onAccount: () => {}, onConnect: () => {}, walletConnecting: false, walletNotice: null,
  backupReady: true, onPhrase: () => {}, showPhrase: () => null,
  phase: 'editing', progress: { signed: 0, total: 0, failed: 0 }, started: false, error: null, backupSkipped: false, onSkipBackup: () => undefined, newCampaignInstead: false, savedFile: null, onFileFound: () => undefined, onSaveAgain: () => undefined,
  onCreate: () => {},
}
const render = (props: Partial<typeof base> = {}) => renderToStaticMarkup(createElement(CheckStep, { ...base, ...props }))
const funded: Partial<typeof base> = {
  draft: { ...base.draft, senderPublicKey: ACCOUNT }, accountExists: true, affordable: { asset: true, reserve: true },
  balances: [{ assetCode: 'USDC', assetIssuer: 'I', balance: '232.5000000' }],
}
const payDisabled = (html: string) => /<button[^>]*disabled=""[^>]*data-testid="create-links"/.test(html)

describe('check and pay', () => {
  it('opens the pay button only when wallet, funds and backup key are all ready', () => {
    expect(payDisabled(render(funded))).toBe(false)
    expect(render(funded)).toContain('You’ll send 40 USDC to 4 people.')
    expect(payDisabled(render())).toBe(true)
    expect(payDisabled(render({ ...funded, backupReady: false }))).toBe(true)
    expect(payDisabled(render({ ...funded, assignedError: 'Line 1 is the wallet that pays for this campaign.' }))).toBe(true)
    expect(payDisabled(render({ ...funded, phase: 'batching' }))).toBe(true)
  })
  it('a renewal without a backup key offers a new campaign, but not once it has started', () => {
    const renewal = { ...funded, backupReady: false, onSkipBackup: null }
    expect(render({ ...renewal, newCampaignInstead: true })).toContain('href="/campaigns/new"')
    expect(render(renewal)).not.toContain('href="/campaigns/new"')
  })
  it('says what is missing in the wallet', () => {
    const html = render({ ...funded, balances: [], affordable: { asset: false, reserve: true } })
    expect(html).toContain('Your wallet has no USDC yet')
    expect(html).toContain('This needs 40.')
    expect(payDisabled(html)).toBe(true)
  })
  it('blocks on a switched account or wrong network', () => {
    const html = render({ ...funded, walletNotice: { text: 'Switch Varial Wallet to Testnet.', blocking: true } })
    expect(html).toContain('Switch Varial Wallet to Testnet.')
    expect(payDisabled(html)).toBe(true)
  })
  it('shows a connection error and prevents repeat clicks while connecting', () => {
    expect(render({ error: 'Switch Varial Wallet to Testnet, then try again.' })).toMatch(/role="alert"[^>]*>Switch Varial Wallet/)
    const html = render({ walletConnecting: true })
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="sender-connect-wallet"/)
  })
  it('keeps manual address entry and a quiet initial state', () => {
    expect(render()).toContain('Wallet address')
    expect(render()).not.toContain('role="alert"')
  })
  it('never lets a renewal or a started run change the paying account', () => {
    expect(render({ ...funded, fixedAccount: true })).not.toContain('sender-connect-wallet')
    expect(render({ ...funded, started: true })).not.toContain('sender-connect-wallet')
  })
})
