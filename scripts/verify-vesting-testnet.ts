/**
 * `LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-testnet` — opt-in Testnet run of
 * vesting funding (D1, #148) through the application's own path: link
 * registration with a schedule, batch preparation, sender signature,
 * submission with the sponsor's signature, and the confirm worker, against a
 * local database and the official Testnet USDC.
 *
 * Disposable Friendbot accounts sign in this process (no wallet UI, no
 * operator keys); the sender buys its Testnet USDC on the Testnet DEX. The
 * output holds public keys, balance IDs and hashes only. Keys are discarded
 * at exit, so the remaining tranches stay on the ledger until they expire.
 *
 * Needs DATABASE_URL (a migrated, disposable database) and REDIS_URL.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
import Decimal from 'decimal.js'
import { applyEnvPlaceholders } from '../tests/env-placeholders'
import { personalOrg } from '../tests/fixtures/tenant'
import { assertLiveTestnet, TESTNET_FRIENDBOT, TESTNET_HORIZON, testnetProtocolSettings } from './lib/testnet-protocol-gate'

if (process.env.LIVE_TESTNET_PROTOCOL !== '1') throw new Error('Set LIVE_TESTNET_PROTOCOL=1 for disposable Testnet verification')
applyEnvPlaceholders()
testnetProtocolSettings(process.env.HORIZON_URL!, process.env.FRIENDBOT_URL ?? TESTNET_FRIENDBOT, process.env.NETWORK_PASSPHRASE)
await assertLiveTestnet()

const { prisma } = await import('../src/lib/db/client')
const { registerLinks } = await import('../src/lib/api/links')
const { prepareBatch, submitBatch } = await import('../src/lib/api/batches')
const { confirmOne } = await import('../src/workers/batch-confirm')
const { computeCost } = await import('../src/lib/campaign/cost')
const { splitIntoTranches } = await import('../src/lib/campaign/tranches')
const { baseReserve: liveBaseReserve } = await import('../src/lib/stellar/horizon')
/**
 * VESTING_SHAPE=wizard: the campaign the wizard creates (open policy, one link
 * split 25/25/25/25), to compare the wizard's reserve preview with the ledger.
 * No claims in this shape: an open link is claimed through the claim page.
 */
const WIZARD = process.env.VESTING_SHAPE === 'wizard'
const { stellarMetadata } = await import('../src/lib/stellar/network')

const server = new Horizon.Server(TESTNET_HORIZON)
const usdc = new Asset('USDC', stellarMetadata('testnet').defaultAsset.assetIssuer)
const sponsorPublicKey = process.env.SPONSOR_PUBLIC_KEY!
const sender = Keypair.random()
const recipient = Keypair.random()
const transactions: { stage: string; hash: string; ledger: number | null; successful: boolean; resultCode?: string }[] = []
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')
const usdcOf = (account: Horizon.AccountResponse) => account.balances.find((b) => 'asset_issuer' in b && b.asset_issuer === usdc.getIssuer() && 'asset_code' in b && b.asset_code === 'USDC')?.balance ?? null

async function friendbot(publicKey: string) {
  const response = await fetch(`${TESTNET_FRIENDBOT}/?addr=${publicKey}`, { signal: AbortSignal.timeout(60_000) })
  assert(response.ok, `Friendbot ${response.status}`)
}

async function submit(stage: string, signer: Keypair, build: (b: TransactionBuilder) => TransactionBuilder, expectFailure?: string) {
  const tx = build(new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })).setTimeout(120).build()
  tx.sign(signer)
  try {
    const result = await server.submitTransaction(tx)
    assert(!expectFailure, `${stage} unexpectedly succeeded`)
    transactions.push({ stage, hash: result.hash, ledger: result.ledger, successful: true })
  } catch (error) {
    const codes = (error as { response?: { data?: { extras?: { result_codes?: { transaction?: string; operations?: string[] } } } } }).response?.data?.extras?.result_codes
    const code = codes?.operations?.find((c) => c !== 'op_success') ?? codes?.transaction
    if (!expectFailure || code !== expectFailure) throw error
    const hash = tx.hash().toString('hex')
    const recorded = await server.transactions().transaction(hash).call().catch(() => null)
    transactions.push({ stage, hash, ledger: recorded?.ledger_attr ?? null, successful: false, resultCode: code })
  }
}

async function waitForLedgerTime(at: Date) {
  for (;;) {
    const latest = (await server.ledgers().order('desc').limit(1).call()).records[0]!
    if (Date.parse(latest.closed_at) >= Math.floor(at.getTime() / 1000) * 1000) return
    await sleep(5000)
  }
}

console.log('1. Disposable Testnet accounts and official Testnet USDC')
await Promise.all([sender, recipient].map((k) => friendbot(k.publicKey())).concat(friendbot(sponsorPublicKey)))
await submit('sender trustline and DEX purchase', sender, (b) =>
  b.addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '500', destination: sender.publicKey(), destAsset: usdc, destAmount: '12', path: [] })))
await submit('recipient trustline', recipient, (b) => b.addOperation(Operation.changeTrust({ asset: usdc })))

console.log(WIZARD ? '2. A wizard-shaped campaign: one open link in four tranches' : '2. A wallet-assigned campaign: one four-tranche link and one single payout')
const user = await prisma.user.create({ data: { username: `vesting-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
const organizationId = await personalOrg(prisma, user.id)
const campaignExpiresAt = new Date('2027-01-16T00:00:00.000Z')
const campaign = await prisma.campaign.create({
  data: {
    userId: user.id, organizationId, name: 'D1 vesting Testnet run', network: 'testnet', senderPublicKey: sender.publicKey(),
    assetCode: 'USDC', assetIssuer: usdc.getIssuer(), amountPerLink: WIZARD ? '10' : '1', linkCount: WIZARD ? 1 : 2, expiresAt: campaignExpiresAt,
    claimPolicy: WIZARD ? 'OPEN' : 'WALLET', fundingMode: 'SPONSORED', sponsorPublicKey, csvExportedAt: new Date(), status: 'DRAFT',
  },
  select: { id: true },
})
const soonUnlock = new Date(Date.now() + 4 * 60_000)
const schedule = [
  { amount: '2.5', expiresAt: '2027-01-14T00:00:00.000Z' },
  { amount: '2.5', unlockAt: soonUnlock.toISOString(), expiresAt: '2027-01-14T00:00:00.000Z' },
  { amount: '2.5', unlockAt: '2027-01-04T00:00:00.000Z', expiresAt: '2027-01-14T00:00:00.000Z' },
  { amount: '2.5', unlockAt: '2027-01-11T00:00:00.000Z', expiresAt: campaignExpiresAt.toISOString() },
]
const keys = [Keypair.random().publicKey(), Keypair.random().publicKey()]
const wizardSplit = splitIntoTranches('10', [{ share: '25', unlockAt: null }, ...['2027-01-04', '2027-01-08', '2027-01-11'].map((d) => ({ share: '25', unlockAt: `${d}T00:00:00.000Z` }))], campaignExpiresAt.toISOString())
const registered = WIZARD
  ? await registerLinks(campaign.id, organizationId, [keys[0]!], ['vesting'], undefined, undefined, undefined, undefined, undefined, [wizardSplit])
  : await registerLinks(campaign.id, organizationId, keys, ['vesting', 'single'], undefined, ['10', null], undefined, [recipient.publicKey(), recipient.publicKey()], undefined, [schedule, null])
// What the wizard's Review step shows, from the same live reserve the app reads.
const preview = computeCost({ amountPerLink: '10', linkCount: 1, tranchesPerLink: 4, reservePerLink: (await liveBaseReserve()).times(2).toString(), maxOpsPerBatch: 90, baseFeeStroops: process.env.BASE_FEE_STROOPS ?? '100', sponsored: true })
assert.equal(registered.kind, 'ok', JSON.stringify(registered))

console.log('3. Prepare, sign, submit (twice), confirm')
const sponsorBefore = await server.loadAccount(sponsorPublicKey)
const prepared = await prepareBatch(campaign.id, organizationId, {})
assert.equal(prepared.kind, 'ok', JSON.stringify(prepared))
if (prepared.kind !== 'ok') throw new Error('unreachable')
const envelope = TransactionBuilder.fromXDR(prepared.value.xdr, Networks.TESTNET) as Transaction
assert.equal(envelope.operations.length, WIZARD ? 6 : 7, 'begin + 4 tranches (+ 1 single) + end')
envelope.sign(sender)
const submitted = await submitBatch(campaign.id, organizationId, { sequence: 1, signedXdr: envelope.toXDR() })
assert.equal(submitted.kind, 'ok', JSON.stringify(submitted))
if (submitted.kind !== 'ok') throw new Error('unreachable')
const again = await submitBatch(campaign.id, organizationId, { sequence: 1, signedXdr: envelope.toXDR() })
assert(again.kind === 'ok' && again.value.replay && again.value.transactionHash === submitted.value.transactionHash, 'a second submit must replay, not fund again')
const batch = await prisma.batch.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { id: true, submittedXdr: true } })
let outcome = ''
for (let attempt = 0; attempt < 24 && outcome !== 'confirmed'; attempt += 1) {
  outcome = await confirmOne(batch.id).catch(() => '')
  if (outcome !== 'confirmed') await sleep(5000)
}
assert.equal(outcome, 'confirmed')
// The exact sponsor-signed envelope, sent again after it settled, is not a second funding.
const resent = await server.submitTransaction(TransactionBuilder.fromXDR(batch.submittedXdr!, Networks.TESTNET) as Transaction).catch((error: { response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } }) => error.response?.data?.extras?.result_codes?.transaction ?? 'error')
const resendOutcome = typeof resent === 'string' ? resent : `same hash ${resent.hash === submitted.value.transactionHash}`
const funding = await server.transactions().transaction(submitted.value.transactionHash).call()
transactions.push({ stage: 'vesting funding (app path, sponsored)', hash: funding.hash, ledger: funding.ledger_attr, successful: funding.successful })
const sponsorAfter = await server.loadAccount(sponsorPublicKey)

console.log('4. Database and ledger agree on every balance')
const link = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id, ephemeralPublicKey: keys[0] }, select: { status: true, balanceId: true, tranches: { orderBy: { index: 'asc' } } } })
const single = WIZARD ? { status: 'ACTIVE', balanceId: 'none' } : await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id, ephemeralPublicKey: keys[1] }, select: { status: true, balanceId: true } })
assert.equal(link.status, 'ACTIVE'); assert.equal(link.balanceId, null); assert.equal(link.tranches.length, 4)
assert.equal(single.status, 'ACTIVE'); assert(single.balanceId)
const balances = []
for (const tranche of link.tranches) {
  assert.equal(tranche.status, 'ACTIVE'); assert(tranche.balanceId)
  const onLedger = await server.claimableBalances().claimableBalance(tranche.balanceId).call()
  const expectedRecipient = tranche.unlockAt
    ? { and: [{ not: { abs_before: iso(tranche.unlockAt) } }, { abs_before: iso(tranche.expiresAt) }] }
    : { abs_before: iso(tranche.expiresAt) }
  const strip = (p: unknown): unknown => JSON.parse(JSON.stringify(p, (k, v) => (k === 'abs_before_epoch' ? undefined : v)))
  assert.equal(onLedger.asset, `USDC:${usdc.getIssuer()}`)
  assert.equal(onLedger.amount, new Decimal(tranche.amount.toString()).toFixed(7))
  assert.equal(onLedger.sponsor, sponsorPublicKey)
  assert.equal(onLedger.claimants[0]!.destination, WIZARD ? keys[0] : recipient.publicKey())
  assert.deepEqual(strip(onLedger.claimants[0]!.predicate), expectedRecipient)
  assert.equal(onLedger.claimants[1]!.destination, sender.publicKey())
  assert.deepEqual(strip(onLedger.claimants[1]!.predicate), { not: { abs_before: iso(tranche.expiresAt) } })
  balances.push({ tranche: tranche.index, balanceId: tranche.balanceId, amount: onLedger.amount, unlockAt: tranche.unlockAt?.toISOString() ?? null, expiresAt: tranche.expiresAt.toISOString(), recipientPredicate: onLedger.claimants[0]!.predicate, senderPredicate: onLedger.claimants[1]!.predicate })
}
const reserveUnits = sponsorAfter.num_sponsoring - sponsorBefore.num_sponsoring
const baseReserve = new Decimal((await server.ledgers().order('desc').limit(1).call()).records[0]!.base_reserve_in_stroops).div(1e7)
assert.equal(reserveUnits, WIZARD ? 8 : 10, 'balances x 2 claimants')
if (WIZARD) assert.equal(preview.totalReserve, baseReserve.times(reserveUnits).toFixed(), 'wizard preview vs ledger')
assert(new Decimal(prepared.value.reserve).equals(baseReserve.times(reserveUnits)), `prepared reserve ${prepared.value.reserve} vs ledger ${baseReserve.times(reserveUnits)}`)

if (!WIZARD) {
console.log('5. The ledger enforces the schedule')
const claim = (balanceId: string) => (b: TransactionBuilder) => b.addOperation(Operation.claimClaimableBalance({ balanceId }))
await submit('claim tranche 1 (unlocked at funding)', recipient, claim(link.tranches[0]!.balanceId!))
await submit('claim tranche 2 before unlock (refused)', recipient, claim(link.tranches[1]!.balanceId!), 'op_cannot_claim')
await submit('claim tranche 3 before unlock (refused)', recipient, claim(link.tranches[2]!.balanceId!), 'op_cannot_claim')
await waitForLedgerTime(soonUnlock)
await submit('claim tranche 2 after unlock', recipient, claim(link.tranches[1]!.balanceId!))
await submit('claim the single payout', recipient, claim(single.balanceId!))
assert.equal(usdcOf(await server.loadAccount(recipient.publicKey())), '6.0000000')
}

const output = {
  status: 'PASS', checkedAt: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, network: 'testnet',
  asset: `USDC:${usdc.getIssuer()}`, assetQualification: 'official Testnet USDC (Circle issuer), bought on the Testnet DEX',
  wallet: 'disposable Node signers; not wallet UI acceptance', path: 'registerLinks -> prepareBatch -> submitBatch (x2) -> confirmOne, local database',
  sender: sender.publicKey(), sponsor: sponsorPublicKey, recipient: recipient.publicKey(), campaignExpiresAt: campaignExpiresAt.toISOString(),
  fundingTransaction: { hash: funding.hash, ledger: funding.ledger_attr, operations: envelope.operations.length, secondSubmit: 'replayed', resendAfterSettlement: resendOutcome },
  shape: WIZARD ? 'wizard: open policy, one link, 25/25/25/25' : 'wallet-assigned: one four-tranche link and one single payout',
  wizardPreview: { balances: preview.balances, totalReserve: preview.totalReserve, totalFee: preview.totalFee, signatures: preview.signatures },
  tranches: balances, ...(WIZARD ? {} : { singlePayout: { balanceId: single.balanceId, amount: '1.0000000' } }),
  reserve: { prepared: prepared.value.reserve, ledgerReserveUnits: reserveUnits, baseReserve: baseReserve.toFixed(), ledgerReserve: baseReserve.times(reserveUnits).toFixed() },
  transactions,
  leftOnLedger: WIZARD ? 'all four tranches (open link key discarded); they lapse at expiry' : 'tranches 3 and 4 (unlock 2027-01-04 and 2027-01-11); keys discarded, so they lapse at expiry',
}
if (process.env.TESTNET_RESULT_FILE) writeFileSync(process.env.TESTNET_RESULT_FILE, JSON.stringify(output, null, 2) + '\n')
console.log(JSON.stringify({ status: output.status, funding: output.fundingTransaction, reserve: output.reserve, transactions }, null, 2))
await prisma.$disconnect()
process.exit(0)
