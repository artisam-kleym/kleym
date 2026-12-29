import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { typedAddressRefusal } from '@/lib/claim/typed-address'
import { isRecipientRefused } from '@/lib/claim/machine'
import { CLAIM_CONFLICT_TYPE } from '@/lib/claim/problem-types'
import { Asset } from '@stellar/stellar-sdk'
import { readinessOf } from '@/lib/stellar/horizon'
import { prepareProofMessage } from '@/lib/claim/prepare-proof'

/*
 * #163: a typed address is paid only when nothing needs its signature — the
 * account exists and already accepts the asset — and never on an
 * assigned-wallet link, whose wallet must approve.
 */
const address = Keypair.random().publicKey(), link = Keypair.random().publicKey()
const base = { address, ephemeralPublicKey: link, assignedWallet: null, policy: 'OPEN', assetCode: 'USDC', amount: '0.25' }
const ready = { exists: true, trusts: true, authorized: true, room: true }

describe('typedAddressRefusal', () => {
  it('pays an existing account that already accepts the asset', () => {
    expect(typedAddressRefusal(base, ready)).toBeNull()
  })

  it('refuses an account that does not exist, before reading anything else', () => {
    expect(typedAddressRefusal(base, { exists: false, trusts: false, authorized: false, room: false })).toMatch(/does not exist/)
  })

  it('refuses an account without the trustline, one the issuer has not authorized, and one without room', () => {
    expect(typedAddressRefusal(base, { ...ready, trusts: false })).toMatch(/no USDC trustline/)
    expect(typedAddressRefusal(base, { ...ready, authorized: false })).toMatch(/not authorized/)
    expect(typedAddressRefusal(base, { ...ready, room: false })).toMatch(/limit is too low to receive 0.25 USDC/)
  })

  it('refuses the link key itself', () => {
    expect(typedAddressRefusal({ ...base, address: link }, ready)).toMatch(/link’s own key/)
  })

  it('never pays a typed address on an assigned-wallet link, even the assigned one', () => {
    expect(typedAddressRefusal({ ...base, policy: 'WALLET', assignedWallet: Keypair.random().publicKey() }, ready)).toMatch(/only be claimed by the wallet it was assigned to/)
    expect(typedAddressRefusal({ ...base, policy: 'WALLET', assignedWallet: address }, ready)).toMatch(/must approve the claim/)
    // Decided before any ledger read.
    expect(typedAddressRefusal({ ...base, policy: 'WALLET', assignedWallet: address }, null)).not.toBeNull()
  })

  it('is offered on open and claim-code links only', () => {
    expect(typedAddressRefusal({ ...base, policy: 'CODE' }, ready)).toBeNull()
    for (const policy of ['EMAIL', 'PASSKEY']) expect(typedAddressRefusal({ ...base, policy }, ready)).toMatch(/cannot be claimed to a typed address/)
  })

  it('maps the refusal to the page going back to the address panel', () => {
    expect(isRecipientRefused(409, CLAIM_CONFLICT_TYPE['recipient-unready'])).toBe(true)
    expect(isRecipientRefused(409, CLAIM_CONFLICT_TYPE['deposit-unready'])).toBe(false)
  })
})

describe('readinessOf (the ledger read behind a typed address)', () => {
  const issuer = Keypair.random().publicKey()
  const usdc = new Asset('USDC', issuer)
  const line = (over: Record<string, unknown> = {}) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '5.0000000', limit: '10.0000000', buying_liabilities: '0.0000000', is_authorized: true, ...over })

  it('accepts an authorized trustline with room, to the last stroop', () => {
    expect(readinessOf([line()], usdc, '5.0000000')).toEqual({ exists: true, trusts: true, authorized: true, room: true })
    expect(readinessOf([line()], usdc, '5.0000001').room).toBe(false)
  })

  it('counts open buy offers against the room', () => {
    expect(readinessOf([line({ buying_liabilities: '4.0000000' })], usdc, '1.0000000').room).toBe(true)
    expect(readinessOf([line({ buying_liabilities: '4.0000001' })], usdc, '1.0000000').room).toBe(false)
  })

  it('needs the same code and issuer, and the issuer\'s authorization', () => {
    expect(readinessOf([line({ asset_issuer: Keypair.random().publicKey() })], usdc, '1').trusts).toBe(false)
    expect(readinessOf([line({ is_authorized: false })], usdc, '1').authorized).toBe(false)
  })

  it('needs no trustline for XLM', () => {
    expect(readinessOf([], Asset.native(), '1')).toEqual({ exists: true, trusts: true, authorized: true, room: true })
  })
})

describe('the prepare proof covers a typed claim', () => {
  it('signs typed only when set, so earlier proofs keep their bytes', () => {
    const input = { ephemeralPublicKey: link, recipientPublicKey: address }
    const plain = prepareProofMessage('https://kleym.test', 'testnet', 'claim', 1, input)
    expect(plain).not.toContain('typed')
    expect(prepareProofMessage('https://kleym.test', 'testnet', 'claim', 1, { ...input, typed: true })).toContain('"typed":true')
  })
})
