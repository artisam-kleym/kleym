import { describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { typedAddressRefusal } from '@/lib/claim/typed-address'
import { isRecipientRefused } from '@/lib/claim/machine'
import { CLAIM_CONFLICT_TYPE } from '@/lib/claim/problem-types'

/*
 * #163: a typed address is paid only when nothing needs its signature — the
 * account exists and already accepts the asset — and never on an
 * assigned-wallet link, whose wallet must approve.
 */
const address = Keypair.random().publicKey(), link = Keypair.random().publicKey()
const base = { address, ephemeralPublicKey: link, assignedWallet: null, assetCode: 'USDC', amount: '0.25' }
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
    expect(typedAddressRefusal({ ...base, assignedWallet: Keypair.random().publicKey() }, ready)).toMatch(/only be claimed by the wallet it was assigned to/)
    expect(typedAddressRefusal({ ...base, assignedWallet: address }, ready)).toMatch(/must approve the claim/)
    // Decided before any ledger read.
    expect(typedAddressRefusal({ ...base, assignedWallet: address }, null)).not.toBeNull()
  })

  it('maps the refusal to the page going back to the address panel', () => {
    expect(isRecipientRefused(409, CLAIM_CONFLICT_TYPE['recipient-unready'])).toBe(true)
    expect(isRecipientRefused(409, CLAIM_CONFLICT_TYPE['deposit-unready'])).toBe(false)
  })
})
