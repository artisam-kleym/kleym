import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../src/generated/prisma/client'
import { expect, type Page } from '@playwright/test'
import { Keypair } from '@stellar/stellar-sdk'
import { stellarMetadata } from '../src/lib/stellar/network'

export type Balance = { assetCode: string; assetIssuer: string | null; balance: string }
export const USDC = stellarMetadata('testnet').defaultAsset
export const BALANCES: Balance[] = [
  { assetCode: 'XLM', assetIssuer: null, balance: '10000.0000000' },
  { ...USDC, balance: '10000.0000000' },
]

/**
 * The two Horizon-backed lookups are stubbed: the wizard is under test, not
 * Horizon, and AGENT.md §7.2 keeps live testnet out of the commit gate.
 * Everything else is the real build, the real CSP and the real download.
 */
export async function stubLookups(page: Page, balances = BALANCES) {
  await page.route('**/api/stellar/account*', (route) => route.fulfill({ json: { network: 'testnet', exists: true, balances } }))
  await page.route('**/api/stellar/reserve', (route) =>
    route.fulfill({ json: { baseReserve: '0.5', claimantsPerLink: 2, reservePerLink: '1.5', sponsoredReservePerLink: '1' } }))
}

export async function fillWhat(page: Page, { amount = '10', people = ['Ana', 'Ben', 'Carla'] as string[] | number, name = '' } = {}) {
  await page.goto('/campaigns/new')
  await page.getByLabel('How much does each person get?').fill(amount)
  if (typeof people === 'number') {
    await page.getByRole('button', { name: 'Just a number of people' }).click()
    await page.getByLabel('How many people?').fill(String(people))
  } else {
    await page.getByLabel(/One name per line/).fill(people.join('\n'))
  }
  if (name) await page.getByLabel(/What is this for/).fill(name)
}

export async function next(page: Page) {
  await expect(page.getByTestId('next-step')).toBeEnabled()
  await page.getByTestId('next-step').click()
}

export async function typeWallet(page: Page, address: string) {
  await page.getByText('Type the wallet address instead').click()
  await page.getByLabel('Wallet address', { exact: true }).fill(address)
}

/** The fallback for devices without a usable passkey. Returns the twelve words as shown. */
export async function useWords(page: Page): Promise<string[]> {
  await page.getByTestId('backup-words').click()
  await page.getByTestId('phrase-new').click()
  const words = await page.getByTestId('phrase-words').locator('li').allInnerTexts()
  await page.getByTestId('phrase-stored').check()
  await page.getByTestId('phrase-understood').check()
  await page.getByTestId('phrase-confirm').click()
  return words.map((w) => w.replace(/^\d+\.\s*/, '').trim())
}

/** The extension's message boundary only: no real wallet and no signature. */
export async function fakeWallet(page: Page, address: string, passphrase = 'Test SDF Network ; September 2015', decline: 'access' | 'sign' | null = null) {
  await page.addInitScript(({ address, passphrase, decline }) => {
    const fixture = window as unknown as { walletAddress: string; walletPassphrase: string; walletDeclines: string | null }
    fixture.walletAddress = address
    fixture.walletPassphrase = passphrase
    // Varial approves a site per network, and hides the address on the others.
    const approved = new Set<string>()
    fixture.walletDeclines = decline
    window.addEventListener('message', (event) => {
      const request = event.data
      if (event.source !== window || request?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return
      const network = fixture.walletPassphrase.startsWith('Test') ? 'TESTNET' : 'PUBLIC'
      if (request.type === 'REQUEST_ACCESS' && fixture.walletDeclines !== 'access') approved.add(network)
      const declined = { apiError: { code: -4, message: 'User declined connection' } }
      const replies: Record<string, Record<string, unknown>> = {
        REQUEST_CONNECTION_STATUS: { isConnected: true },
        REQUEST_ACCESS: fixture.walletDeclines === 'access' ? declined : { publicKey: fixture.walletAddress },
        REQUEST_PUBLIC_KEY: { publicKey: approved.has(network) ? fixture.walletAddress : '' },
        REQUEST_NETWORK: { network, networkPassphrase: fixture.walletPassphrase },
        // @stellar/freighter-api 6 asks for network details; an unanswered request never settles.
        REQUEST_NETWORK_DETAILS: { networkDetails: { network, networkPassphrase: fixture.walletPassphrase } },
        SUBMIT_TRANSACTION: fixture.walletDeclines === 'sign' ? declined : { signedTransaction: 'signed-by-fixture', signerAddress: fixture.walletAddress },
      }
      const response = replies[request.type as string]
      if (response) window.postMessage({ ...response, source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId }, location.origin)
    })
  }, { address, passphrase, decline })
}

/** Everything after "create", answered by a fixture. Nothing is registered or paid. Returns the calls, in order. */
export async function stubCampaignApi(page: Page): Promise<string[]> {
  const calls: string[] = []
  const answer = (pattern: string, name: string, body: () => unknown) =>
    page.route(pattern, (route) => {
      if (name !== 'create' || route.request().method() === 'POST') calls.push(name)
      return route.fulfill({ json: body() as object })
    })
  let prepared = 0
  await page.route('**/api/auth/mfa/status', (route) => route.fulfill({ json: { stepUp: 'not-enrolled', totp: null, passkeys: [] } }))
  await answer('**/api/campaigns', 'create', () => ({ id: `fixture-${calls.length}` }))
  await answer('**/api/campaigns/*/links', 'links', () => ({}))
  await answer('**/api/campaigns/*/export', 'export', () => ({}))
  await answer('**/api/campaigns/*/batches/prepare', 'prepare', () => ({ sequence: prepared++, xdr: 'fixture' }))
  await answer('**/api/campaigns/*/batches/submit', 'submit', () => ({}))
  await answer('**/api/campaigns/*/batches', 'status', () => ({ batches: [{ sequence: prepared - 1, status: 'CONFIRMED', errorCode: null }] }))
  return calls
}

/** Stands in for the payment, which these tests never send to the network. */
export async function markPaid(campaignId: string) {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
  try {
    await prisma.claimLink.updateMany({ where: { campaignId }, data: { status: 'ACTIVE' } })
    await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'ACTIVE' } })
  } finally {
    await prisma.$disconnect()
  }
}

/** A campaign written straight to the database, for pages that start from one. */
export async function storedCampaign(senderPublicKey: string, name: string, links: ('PENDING' | 'FAILED' | 'ACTIVE' | 'CLAIMED' | 'EXPIRED')[], data: { status: 'CREATING' | 'PARTIAL' | 'EXPIRED'; ended?: boolean }): Promise<string> {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
  try {
    const member = await prisma.membership.findFirstOrThrow({ where: { user: { username: process.env.E2E_USERNAME ?? 'e2e' } } })
    const { id } = await prisma.campaign.create({
      data: {
        userId: member.userId, organizationId: member.organizationId, name, network: 'testnet', senderPublicKey,
        ...USDC, amountPerLink: '10', linkCount: links.length, status: data.status, csvExportedAt: new Date(),
        expiresAt: new Date(Date.now() + (data.ended ? -60_000 : 86_400_000)),
        links: { create: links.map((status, i) => ({ status, amount: '10', label: ['Ana', 'Ben', 'Carla'][i]!, ephemeralPublicKey: Keypair.random().publicKey() })) },
      },
      select: { id: true },
    })
    return id
  } finally {
    await prisma.$disconnect()
  }
}

export const fitsScreen = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** Evidence screenshots, only when a folder is given. */
export async function shoot(page: Page, name: string) {
  if (!process.env.E2E_EVIDENCE_DIR) return
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
  await page.screenshot({ path: `${process.env.E2E_EVIDENCE_DIR}/${name}.png`, fullPage: true })
}
