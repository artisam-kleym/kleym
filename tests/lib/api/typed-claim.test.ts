import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Asset, Horizon, Keypair, Networks, NotFoundError } from '@stellar/stellar-sdk'
import { env } from '@/lib/config/env'
import { recipientReadiness } from '@/lib/stellar/horizon'
import { prepareClaim, prepareMaterialise } from '@/lib/api/claims'

/*
 * #163: a typed address is checked on the ledger again right before TX2,
 * because the account may change after TX1 landed. These run the real
 * readiness read (`recipientReadiness`) against a stubbed Horizon account, so
 * the refusal is the one a recipient would see, and nothing is signed.
 */
const db = vi.hoisted(() => ({ claimLink: { findUnique: vi.fn() }, ledgerAttempt: { findUnique: vi.fn(), create: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() } }))
vi.mock('@/lib/db/client', () => ({ prisma: db }))

const balance = vi.hoisted(() => vi.fn())
vi.mock('@/lib/stellar/horizon', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/stellar/horizon')>()), loadClaimableBalance: balance }))

const issuer = Keypair.random().publicKey()
const usdc = new Asset('USDC', issuer)
const ephemeral = Keypair.random().publicKey()
const recipient = Keypair.random().publicKey()
const balanceId = `00000000${'b'.repeat(64)}`

function link(claimPolicy = 'OPEN') {
  return {
    id: 'link', status: 'ACTIVE', balanceId, campaignId: 'campaign', amount: '0.2500000', suspendedAt: null, recipientPublicKey: null, tranches: [],
    campaign: {
      network: env.STELLAR_NETWORK, assetCode: 'USDC', assetIssuer: issuer, expiresAt: new Date(Date.now() + 86_400_000), status: 'ACTIVE',
      sponsorPublicKey: env.SPONSOR_PUBLIC_KEY, suspendedAt: null, receiveAsAssets: [], allowExchangeDeposit: false, claimPolicy, senderPublicKey: Keypair.random().publicKey(),
    },
  }
}

/** The recipient's account as Horizon returns it: with or without the USDC line. */
function account(lines: Record<string, unknown>[]) {
  return { balances: [{ asset_type: 'native', balance: '9.0000000' }, ...lines] } as unknown as Horizon.AccountResponse
}
const usdcLine = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '0.0000000', limit: '922337203685.4775807', buying_liabilities: '0.0000000', is_authorized: true }

let loadAccount: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  db.claimLink.findUnique.mockResolvedValue(link())
  db.ledgerAttempt.findUnique.mockResolvedValue(null)
  balance.mockResolvedValue({ id: balanceId, asset: `USDC:${issuer}`, amount: '0.2500000', claimants: [] })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ network_passphrase: Networks.TESTNET })))
  loadAccount = vi.spyOn(Horizon.Server.prototype, 'loadAccount')
})
afterEach(() => {
  loadAccount.mockRestore()
  vi.unstubAllGlobals()
})

describe('typed-address claim, refused at TX2 after TX1 landed', () => {
  it('refuses when the trustline was removed after TX1, before anything is built or signed', async () => {
    loadAccount.mockResolvedValue(account([]))
    const result = await prepareClaim(ephemeral, recipient, undefined, undefined, undefined, true)
    expect(result).toMatchObject({ kind: 'conflict', reason: 'recipient-unready' })
    if (result.kind === 'conflict') expect(result.detail).toMatch(/no USDC trustline/)
    // One read, of the typed account: the sponsor is never read, so nothing was built or signed.
    expect(loadAccount).toHaveBeenCalledTimes(1)
    expect(loadAccount).toHaveBeenCalledWith(recipient)
  })

  it('refuses when the account was merged away after TX1 (Horizon 404)', async () => {
    loadAccount.mockRejectedValue(new NotFoundError('Resource Missing', { status: 404 }))
    const result = await prepareClaim(ephemeral, recipient, undefined, undefined, undefined, true)
    expect(result).toMatchObject({ kind: 'conflict', reason: 'recipient-unready' })
    if (result.kind === 'conflict') expect(result.detail).toMatch(/does not exist/)
  })

  it('refuses when the issuer de-authorized the line or open buy offers took its room', async () => {
    loadAccount.mockResolvedValue(account([{ ...usdcLine, is_authorized: false }]))
    const deauthorized = await prepareClaim(ephemeral, recipient, undefined, undefined, undefined, true)
    if (deauthorized.kind === 'conflict') expect(deauthorized.detail).toMatch(/not authorized/)
    else expect.fail('expected a refusal')

    loadAccount.mockResolvedValue(account([{ ...usdcLine, limit: '1.0000000', balance: '0.5000000', buying_liabilities: '0.3000000' }]))
    const full = await prepareClaim(ephemeral, recipient, undefined, undefined, undefined, true)
    if (full.kind === 'conflict') expect(full.detail).toMatch(/limit is too low to receive 0.2500000 USDC/)
    else expect.fail('expected a refusal')
  })

  it('refuses a conversion or exchange memo with a typed address without reading the account', async () => {
    const result = await prepareClaim(ephemeral, recipient, { assetCode: 'XLM', assetIssuer: null }, undefined, undefined, true)
    expect(result).toMatchObject({ kind: 'conflict', reason: 'recipient-unready' })
    expect(loadAccount).not.toHaveBeenCalled()
  })

  it('refuses a typed address on an email-policy link before reading the account', async () => {
    db.claimLink.findUnique.mockResolvedValue(link('EMAIL'))
    const result = await prepareMaterialise(ephemeral, recipient)
    expect(result).toMatchObject({ kind: 'conflict', reason: 'recipient-unready' })
    expect(loadAccount).not.toHaveBeenCalled()
  })

  it('refuses before TX1 too, with the same ledger read', async () => {
    loadAccount.mockResolvedValue(account([]))
    const result = await prepareMaterialise(ephemeral, recipient)
    expect(result).toMatchObject({ kind: 'conflict', reason: 'recipient-unready' })
    expect(loadAccount).toHaveBeenCalledTimes(1)
  })
})

describe('recipientReadiness (Horizon boundary)', () => {
  it('reads a 404 as an account that does not exist, by status or by the SDK error', async () => {
    loadAccount.mockRejectedValueOnce(new NotFoundError('Resource Missing', { status: 404 }))
    await expect(recipientReadiness(recipient, usdc, '1')).resolves.toEqual({ exists: false, trusts: false, authorized: false, room: false })
    loadAccount.mockRejectedValueOnce(Object.assign(new Error('missing'), { response: { status: 404 } }))
    await expect(recipientReadiness(recipient, usdc, '1')).resolves.toMatchObject({ exists: false })
  })

  it('never turns another Horizon failure into a refusal: it throws, so the claim is retried, not refused', async () => {
    loadAccount.mockRejectedValueOnce(Object.assign(new Error('upstream'), { response: { status: 503 } }))
    await expect(recipientReadiness(recipient, usdc, '1')).rejects.toThrow('upstream')
  })

  it('reads an existing account with an authorized line and room as ready', async () => {
    loadAccount.mockResolvedValueOnce(account([usdcLine]))
    await expect(recipientReadiness(recipient, usdc, '0.25')).resolves.toEqual({ exists: true, trusts: true, authorized: true, room: true })
  })
})
