/**
 * Vesting tranches in the funding builder (D1, #148). No network: the
 * predicates are evaluated here exactly as the protocol defines them
 * (`before_absolute_time` holds while the ledger close time is strictly
 * earlier), so each boundary is checked to the second.
 */
import { describe, expect, it } from 'vitest'
import { Account, Asset, Keypair, Networks, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { balanceIdsOf, buildBatchTransaction, claimantsFor, planBatches, verifyBatchTransaction, type BatchLink, type BatchTranche } from '@/lib/stellar/batch'

const PASSPHRASE = Networks.TESTNET
const CAMPAIGN_EXPIRES = new Date('2027-06-01T00:00:00.000Z')
const SPONSORED_CAPACITY = 90 - 2
const sender = Keypair.random()
const sponsor = Keypair.random()
const usdc = new Asset('USDC', Keypair.random().publicKey())

/** Whether `predicate` lets its claimant claim in a ledger closing at `at`. */
function holds(predicate: xdr.ClaimPredicate, at: Date): boolean {
  const t = BigInt(Math.floor(at.getTime() / 1000))
  switch (predicate.switch().name) {
    case 'claimPredicateUnconditional': return true
    case 'claimPredicateAnd': return predicate.andPredicates().every((p) => holds(p, at))
    case 'claimPredicateOr': return predicate.orPredicates().some((p) => holds(p, at))
    case 'claimPredicateNot': return !holds(predicate.notPredicate()!, at)
    case 'claimPredicateBeforeAbsoluteTime': return t < BigInt(predicate.absBefore().toString())
    default: throw new Error(`unexpected predicate ${predicate.switch().name}`)
  }
}

const schedule = (): BatchTranche[] => [
  { index: 1, amount: '10', unlockAt: null, expiresAt: new Date('2027-03-01T00:00:00.000Z') },
  { index: 2, amount: '20', unlockAt: new Date('2027-01-01T00:00:00.000Z'), expiresAt: new Date('2027-04-01T00:00:00.000Z') },
  { index: 3, amount: '30', unlockAt: new Date('2027-02-01T00:00:00.000Z'), expiresAt: new Date('2027-05-01T00:00:00.000Z') },
  { index: 4, amount: '40.1234567', unlockAt: new Date('2027-03-01T00:00:00.000Z'), expiresAt: CAMPAIGN_EXPIRES },
]
const vesting = (n: number, seed = 'V'): BatchLink[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${seed}${i}`, ephemeralPublicKey: Keypair.random().publicKey(), amount: '100.1234567', tranches: schedule() }))
const single = (n: number, seed = 'S'): BatchLink[] => Array.from({ length: n }, (_, i) => ({ id: `${seed}${i}`, ephemeralPublicKey: Keypair.random().publicKey() }))

function build(batch: BatchLink[]) {
  return buildBatchTransaction({
    senderAccount: new Account(sender.publicKey(), '100'),
    sponsorAccount: new Account(sponsor.publicKey(), '200'),
    senderPublicKey: sender.publicKey(),
    asset: usdc,
    amountPerLink: '5',
    expiresAt: CAMPAIGN_EXPIRES,
    links: batch,
    networkPassphrase: PASSPHRASE,
    baseFee: '100',
    timeoutSeconds: 300,
  })
}
const decode = (envelope: string) => TransactionBuilder.fromXDR(envelope, PASSPHRASE) as Transaction

describe('tranche claimants', () => {
  const recipient = Keypair.random().publicKey()
  const unlock = new Date('2027-01-01T00:00:00.000Z')
  const expiry = new Date('2027-03-01T00:00:00.000Z')
  const [toRecipient, toSender] = claimantsFor(recipient, sender.publicKey(), expiry, unlock)
  const second = (date: Date, delta: number) => new Date(date.getTime() + delta * 1000)

  it('refuses the recipient before unlock and accepts at unlock', () => {
    expect(holds(toRecipient!.predicate, second(unlock, -1))).toBe(false)
    expect(holds(toRecipient!.predicate, unlock)).toBe(true)
  })

  it('accepts the recipient until just before expiry and refuses at expiry', () => {
    expect(holds(toRecipient!.predicate, second(expiry, -1))).toBe(true)
    expect(holds(toRecipient!.predicate, expiry)).toBe(false)
  })

  it('lets the sender claim from expiry only, so the two never overlap', () => {
    for (const at of [second(unlock, -1), unlock, second(expiry, -1)]) expect(holds(toSender!.predicate, at)).toBe(false)
    expect(holds(toSender!.predicate, expiry)).toBe(true)
    for (const at of [second(unlock, -1), unlock, second(expiry, -1), expiry, second(expiry, 1)]) {
      expect(holds(toRecipient!.predicate, at) && holds(toSender!.predicate, at)).toBe(false)
    }
  })

  it('keeps the original predicate when there is no unlock time', () => {
    const [plain] = claimantsFor(recipient, sender.publicKey(), expiry)
    expect(plain!.predicate.switch().name).toBe('claimPredicateBeforeAbsoluteTime')
    expect(holds(plain!.predicate, new Date(0))).toBe(true)
  })
})

describe('a four-tranche link', () => {
  const batch = vesting(1)
  const built = build(batch)
  const tx = decode(built.xdr)
  const creates = tx.operations.slice(1, -1)

  it('creates four balances with the asset, amounts and claimants of its schedule', () => {
    expect(tx.operations).toHaveLength(6)
    expect(tx.operations[0]!.type).toBe('beginSponsoringFutureReserves')
    expect(tx.operations.at(-1)!.type).toBe('endSponsoringFutureReserves')
    expect(creates.map((op) => op.type === 'createClaimableBalance' && op.amount)).toEqual(['10.0000000', '20.0000000', '30.0000000', '40.1234567'])
    for (const [i, op] of creates.entries()) {
      if (op.type !== 'createClaimableBalance') throw new Error('not a balance')
      const tranche = schedule()[i]!
      expect(op.asset.equals(usdc)).toBe(true)
      expect(op.source).toBe(sender.publicKey())
      expect(op.claimants.map((c) => c.destination)).toEqual([batch[0]!.ephemeralPublicKey, sender.publicKey()])
      const [toRecipient, toSender] = op.claimants
      if (tranche.unlockAt) expect(holds(toRecipient!.predicate, new Date(tranche.unlockAt.getTime() - 1000))).toBe(false)
      expect(holds(toRecipient!.predicate, tranche.unlockAt ?? new Date(0))).toBe(true)
      expect(holds(toRecipient!.predicate, tranche.expiresAt)).toBe(false)
      expect(holds(toSender!.predicate, tranche.expiresAt)).toBe(true)
    }
  })

  it('maps every tranche to its own balance ID, the same ones a submitted envelope yields', () => {
    expect(built.balanceIds.map((b) => [b.linkId, b.trancheIndex])).toEqual([['V0', 1], ['V0', 2], ['V0', 3], ['V0', 4]])
    expect(new Set(built.balanceIds.map((b) => b.balanceId)).size).toBe(4)
    expect(balanceIdsOf(tx, batch)).toEqual(built.balanceIds)
  })

  it('pays an assigned wallet when the link has one', () => {
    const wallet = Keypair.random().publicKey()
    const op = decode(build([{ ...batch[0]!, recipientPublicKey: wallet }]).xdr).operations[1]!
    expect(op.type === 'createClaimableBalance' && op.claimants[0]!.destination).toBe(wallet)
  })
})

describe('batching by balances', () => {
  it('fits 22 four-tranche links in one sponsored 90-operation transaction and spills the 23rd', () => {
    expect(planBatches(vesting(22), SPONSORED_CAPACITY).map((p) => p.links.length)).toEqual([22])
    expect(planBatches(vesting(23), SPONSORED_CAPACITY).map((p) => p.links.length)).toEqual([22, 1])
    expect(decode(build(vesting(22)).xdr).operations).toHaveLength(90)
  })

  it('never splits a link across transactions and keeps link order', () => {
    const all = [...single(86), ...vesting(2)]
    const plan = planBatches(all, SPONSORED_CAPACITY)
    expect(plan.map((p) => p.links.length)).toEqual([86, 2])
    expect(plan.flatMap((p) => p.links.map((l) => l.id))).toEqual(all.map((l) => l.id))
    for (const p of plan) expect(decode(build(p.links).xdr).operations.length).toBeLessThanOrEqual(90)
  })

  it('plans single-payout campaigns exactly as before', () => {
    expect(planBatches(single(177), SPONSORED_CAPACITY).map((p) => p.links.length)).toEqual([88, 88, 1])
  })

  it('refuses a link that cannot fit any batch', () => {
    expect(() => planBatches(vesting(1), 3)).toThrow()
  })
})

describe('verifying a tranche batch', () => {
  const batch = vesting(2)
  const expected = {
    senderPublicKey: sender.publicKey(),
    sponsorPublicKey: sponsor.publicKey(),
    asset: usdc,
    amountPerLink: '5',
    expiresAt: CAMPAIGN_EXPIRES,
    links: batch,
    networkPassphrase: PASSPHRASE,
    baseFee: '100',
  }
  const signed = (links: BatchLink[]) => {
    const tx = decode(build(links).xdr)
    tx.sign(sender)
    return tx.toXDR()
  }

  it('accepts the envelope it prepared', () => {
    expect(verifyBatchTransaction(signed(batch), expected)).toMatchObject({ ok: true })
  })

  it('rejects a moved unlock, a changed tranche amount and a missing tranche', () => {
    const earlier = batch.map((l, i) => (i === 1 ? { ...l, tranches: l.tranches!.map((t) => (t.index === 4 ? { ...t, unlockAt: null } : t)) } : l))
    expect(verifyBatchTransaction(signed(earlier), expected)).toEqual({ ok: false, reason: 'wrong-claimants' })
    const richer = batch.map((l, i) => (i === 0 ? { ...l, tranches: l.tranches!.map((t) => (t.index === 2 ? { ...t, amount: '21' } : t)) } : l))
    expect(verifyBatchTransaction(signed(richer), expected)).toEqual({ ok: false, reason: 'wrong-amount' })
    const shorter = batch.map((l, i) => (i === 0 ? { ...l, tranches: l.tranches!.slice(0, 3) } : l))
    expect(verifyBatchTransaction(signed(shorter), expected)).toEqual({ ok: false, reason: 'wrong-operation-count' })
  })

  it('rejects an envelope that funds the whole amount as one balance', () => {
    const flattened = batch.map((l) => ({ ...l, tranches: [] }))
    expect(verifyBatchTransaction(signed(flattened), expected)).toMatchObject({ ok: false })
  })

})
