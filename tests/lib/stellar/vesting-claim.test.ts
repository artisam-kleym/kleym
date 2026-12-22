/**
 * Vesting claims (D1, #160): one TX2 claims every unlocked tranche of a link
 * and forwards their sum. The single-payout envelope does not change.
 */
import { describe, expect, it } from 'vitest'
import { Account, Asset, Keypair, Networks, Transaction, TransactionBuilder } from '@stellar/stellar-sdk'
import { buildClaim, claimedBalanceIds, type ClaimContext } from '@/lib/stellar/claim'

const sponsor = Keypair.random(), ephemeral = Keypair.random(), recipient = Keypair.random()
const USDC = new Asset('USDC', Keypair.random().publicKey())
const ids = ['a', 'b', 'c'].map((c) => `00000000${c.repeat(64)}`)
const parse = (xdr: string) => TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction
const context = (overrides: Partial<ClaimContext> = {}): ClaimContext => ({
  sponsorAccount: new Account(sponsor.publicKey(), '100'), sponsorPublicKey: sponsor.publicKey(),
  ephemeralPublicKey: ephemeral.publicKey(), recipientPublicKey: recipient.publicKey(), asset: USDC,
  amount: '7.5000000', balanceId: ids[0]!, networkPassphrase: Networks.TESTNET, baseFee: '1000', ...overrides,
})
const facts = { ephemeralExists: true, ephemeralTrusts: true, recipientExists: true, recipientTrusts: true }

describe('vesting TX2', () => {
  it('claims every listed tranche balance, then forwards their sum once and merges', () => {
    const tx = parse(buildClaim(context({ balanceIds: ids }), facts).xdr)
    const claims = tx.operations.filter((op) => op.type === 'claimClaimableBalance')
    expect(claims.map((op) => op.type === 'claimClaimableBalance' && op.balanceId)).toEqual(ids)
    expect(claims.every((op) => op.source === ephemeral.publicKey())).toBe(true)
    const payments = tx.operations.filter((op) => op.type === 'payment')
    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ amount: '7.5000000', destination: recipient.publicKey() })
    expect(tx.operations.at(-1)?.type).toBe('accountMerge')
  })

  it('leaves the single-payout envelope byte-identical', () => {
    const plain = buildClaim(context(), facts).xdr
    expect(buildClaim(context({ balanceIds: [ids[0]!] }), facts).xdr).toBe(plain)
    expect(claimedBalanceIds(context())).toEqual([ids[0]])
    expect(claimedBalanceIds(context({ balanceIds: [] }))).toEqual([ids[0]])
  })

  it('an assigned wallet claims each unlocked tranche itself, with nothing forwarded', () => {
    const tx = parse(buildClaim(context({ walletBound: true, balanceIds: ids.slice(0, 2) }), facts).xdr)
    expect(tx.operations.map((op) => op.type)).toEqual(['claimClaimableBalance', 'claimClaimableBalance'])
    expect(tx.operations.every((op) => op.source === recipient.publicKey())).toBe(true)
  })
})
