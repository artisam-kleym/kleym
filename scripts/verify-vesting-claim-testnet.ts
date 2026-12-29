/**
 * `LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-claim-testnet` — opt-in Testnet
 * run of vesting claims (D1, #160) through the application's own claim path:
 * the same `prepareMaterialise`, `prepareClaim` and `submitClaim` the claim
 * page's routes call, against a local database and the official Testnet USDC.
 *
 * One open-policy link in two tranches, unlocking a few minutes apart:
 *   1. before the first unlock, prepare refuses (`locked`) and builds nothing;
 *   2. after it, round 1 (TX1 + TX2) claims tranche 1 only; the link stays live;
 *   3. a second prepare before tranche 2 unlocks is refused again;
 *   4. after it, round 2 claims tranche 2 and completes the link.
 *
 * Disposable Friendbot accounts sign in this process (no wallet UI, no
 * operator keys); the link key is generated here as the sender's browser
 * would. The output holds public keys, balance IDs and hashes only.
 *
 * Needs DATABASE_URL (a migrated, disposable database) and REDIS_URL.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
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
const { prepareMaterialise, prepareClaim, submitClaim, resolveLink, unavailableLink } = await import('../src/lib/api/claims')
const { stellarMetadata } = await import('../src/lib/stellar/network')

const server = new Horizon.Server(TESTNET_HORIZON)
const usdc = new Asset('USDC', stellarMetadata('testnet').defaultAsset.assetIssuer)
const sponsorPublicKey = process.env.SPONSOR_PUBLIC_KEY!
const sender = Keypair.random()
const recipient = Keypair.random()
const linkKey = Keypair.random()
const transactions: { stage: string; hash: string; ledger: number | null; successful: boolean; resultCode?: string }[] = []
const refusals: { stage: string; reason: string | undefined; detail: string }[] = []
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const usdcOf = (account: Horizon.AccountResponse) => account.balances.find((b) => 'asset_issuer' in b && b.asset_issuer === usdc.getIssuer() && 'asset_code' in b && b.asset_code === 'USDC')?.balance ?? null

async function friendbot(publicKey: string) {
  const response = await fetch(`${TESTNET_FRIENDBOT}/?addr=${publicKey}`, { signal: AbortSignal.timeout(60_000) })
  assert(response.ok, `Friendbot ${response.status}`)
}

async function submit(stage: string, signer: Keypair, build: (b: TransactionBuilder) => TransactionBuilder) {
  const tx = build(new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })).setTimeout(120).build()
  tx.sign(signer)
  const result = await server.submitTransaction(tx)
  transactions.push({ stage, hash: result.hash, ledger: result.ledger, successful: true })
}

async function waitForLedgerTime(at: Date) {
  for (;;) {
    const latest = (await server.ledgers().order('desc').limit(1).call()).records[0]!
    // The app judges by the exact stored time, so wait for a ledger at or past it, not just its second.
    if (Date.parse(latest.closed_at) >= Math.ceil(at.getTime() / 1000) * 1000) return
    await sleep(5000)
  }
}

async function record(stage: string, hash: string) {
  const tx = await server.transactions().transaction(hash).call()
  transactions.push({ stage, hash, ledger: tx.ledger_attr, successful: tx.successful })
}

/** Signs as the link key, as the claim page does with the key from the fragment. */
const signAsLink = (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction
  tx.sign(linkKey)
  return tx
}

/** One claim round through the app path: TX1, a ledger, TX2 (recipient signs only when it must). */
async function claimRound(round: number) {
  const materialise = await prepareMaterialise(linkKey.publicKey())
  assert.equal(materialise.kind, 'ok', `round ${round} materialise: ${JSON.stringify(materialise)}`)
  if (materialise.kind !== 'ok') throw new Error('unreachable')
  if (materialise.value.xdr) {
    const tx1 = signAsLink(materialise.value.xdr)
    const sent = await submitClaim(linkKey.publicKey(), tx1.toXDR(), 'materialise')
    assert.equal(sent.kind, 'ok', `round ${round} TX1: ${JSON.stringify(sent)}`)
    if (sent.kind === 'ok') await record(`round ${round} TX1 (temporary account)`, sent.value.hash)
  }
  for (let attempt = 0; ; attempt += 1) {
    const prepared = await prepareClaim(linkKey.publicKey(), recipient.publicKey())
    if (prepared.kind === 'conflict' && prepared.reason === 'not-ready' && attempt < 12) { await sleep(3000); continue }
    assert.equal(prepared.kind, 'ok', `round ${round} prepare: ${JSON.stringify(prepared)}`)
    if (prepared.kind !== 'ok') throw new Error('unreachable')
    const tx2 = signAsLink(prepared.value.xdr)
    if (prepared.value.needsRecipientSignature) tx2.sign(recipient)
    const sent = await submitClaim(linkKey.publicKey(), tx2.toXDR(), 'claim')
    assert.equal(sent.kind, 'ok', `round ${round} TX2: ${JSON.stringify(sent)}`)
    if (sent.kind !== 'ok') throw new Error('unreachable')
    await record(`round ${round} TX2 (claims tranches ${prepared.value.tranches?.join(', ')})`, sent.value.hash)
    return { hash: sent.value.hash, tranches: prepared.value.tranches, operations: prepared.value.operations }
  }
}

async function expectLocked(stage: string) {
  const refused = await prepareMaterialise(linkKey.publicKey())
  assert(refused.kind === 'conflict' && refused.reason === 'locked', `${stage}: ${JSON.stringify(refused)}`)
  refusals.push({ stage, reason: refused.reason, detail: refused.detail })
  const attempts = await prisma.ledgerAttempt.count({ where: { scope: { startsWith: 'materialise:' }, campaignId: campaign.id, status: 'PREPARED' } })
  assert.equal(attempts, 0, 'a locked refusal prepares nothing')
}

console.log('1. Disposable Testnet accounts and official Testnet USDC')
await Promise.all([sender, recipient].map((k) => friendbot(k.publicKey())).concat(friendbot(sponsorPublicKey)))
await submit('sender trustline and DEX purchase', sender, (b) =>
  b.addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '500', destination: sender.publicKey(), destAsset: usdc, destAmount: '3', path: [] })))

console.log('2. An open link paid in two tranches, unlocking a few minutes apart')
const user = await prisma.user.create({ data: { username: `vesting-claim-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
const organizationId = await personalOrg(prisma, user.id)
const campaignExpiresAt = new Date(Date.now() + 2 * 86_400_000)
const campaign = await prisma.campaign.create({
  data: {
    userId: user.id, organizationId, name: 'D1 vesting claim Testnet run', network: 'testnet', senderPublicKey: sender.publicKey(),
    assetCode: 'USDC', assetIssuer: usdc.getIssuer(), amountPerLink: '2', linkCount: 1, expiresAt: campaignExpiresAt,
    claimPolicy: 'OPEN', fundingMode: 'SPONSORED', sponsorPublicKey, csvExportedAt: new Date(), status: 'DRAFT',
  },
  select: { id: true },
})
const firstUnlock = new Date(Date.now() + 3 * 60_000)
const secondUnlock = new Date(firstUnlock.getTime() + 2 * 60_000)
const schedule = [
  { amount: '1.25', unlockAt: firstUnlock.toISOString(), expiresAt: campaignExpiresAt.toISOString() },
  { amount: '0.75', unlockAt: secondUnlock.toISOString(), expiresAt: campaignExpiresAt.toISOString() },
]
const registered = await registerLinks(campaign.id, organizationId, [linkKey.publicKey()], ['vesting'], undefined, ['2'], undefined, undefined, undefined, [schedule])
assert.equal(registered.kind, 'ok', JSON.stringify(registered))

const prepared = await prepareBatch(campaign.id, organizationId, {})
assert.equal(prepared.kind, 'ok', JSON.stringify(prepared))
if (prepared.kind !== 'ok') throw new Error('unreachable')
const envelope = TransactionBuilder.fromXDR(prepared.value.xdr, Networks.TESTNET) as Transaction
envelope.sign(sender)
const funded = await submitBatch(campaign.id, organizationId, { sequence: 1, signedXdr: envelope.toXDR() })
assert.equal(funded.kind, 'ok', JSON.stringify(funded))
if (funded.kind !== 'ok') throw new Error('unreachable')
const batch = await prisma.batch.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { id: true } })
let outcome = ''
for (let attempt = 0; attempt < 24 && outcome !== 'confirmed'; attempt += 1) {
  outcome = await confirmOne(batch.id).catch(() => '')
  if (outcome !== 'confirmed') await sleep(5000)
}
assert.equal(outcome, 'confirmed')
await record('vesting funding (app path, sponsored)', funded.value.transactionHash)
const tranches = await prisma.claimTranche.findMany({ where: { link: { campaignId: campaign.id } }, orderBy: { index: 'asc' }, select: { index: true, balanceId: true, amount: true, unlockAt: true } })
const sponsorFunded = await server.loadAccount(sponsorPublicKey)

console.log('3. Resolve shows the schedule; a claim before the first unlock is refused')
const resolved = await resolveLink(linkKey.publicKey())
assert.deepEqual(resolved.schedule.map((t) => t.state), ['locked', 'locked'])
await expectLocked('prepare before tranche 1 unlocks')

console.log(`4. After ${firstUnlock.toISOString()}: round 1 claims tranche 1 only`)
await waitForLedgerTime(firstUnlock)
const round1 = await claimRound(1)
assert.deepEqual(round1.tranches, [1])
const afterRound1 = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { status: true, tranches: { orderBy: { index: 'asc' }, select: { status: true, claimTxHash: true } } } })
assert.equal(afterRound1.status, 'ACTIVE')
assert.equal(afterRound1.tranches[0]!.claimTxHash, round1.hash)
assert.equal(afterRound1.tranches[1]!.status, 'ACTIVE')
assert.equal(await server.claimableBalances().claimableBalance(tranches[0]!.balanceId!).call().then(() => 'present', () => 'gone'), 'gone')
assert.equal(usdcOf(await server.loadAccount(recipient.publicKey())), '1.2500000')
assert.equal(await server.loadAccount(linkKey.publicKey()).then(() => 'exists', () => 'merged'), 'merged')

if (Date.now() < secondUnlock.getTime() - 15_000) await expectLocked('prepare after round 1, before tranche 2 unlocks')

console.log(`5. After ${secondUnlock.toISOString()}: round 2 claims tranche 2 and completes the link`)
await waitForLedgerTime(secondUnlock)
const round2 = await claimRound(2)
assert.deepEqual(round2.tranches, [2])
const done = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { status: true, claimTxHash: true, deliveredAmount: true } })
assert.equal(done.status, 'CLAIMED')
assert.equal(done.claimTxHash, round2.hash)
assert.equal(done.deliveredAmount?.toString(), '2')
assert.equal(usdcOf(await server.loadAccount(recipient.publicKey())), '2.0000000')
assert.equal(await server.loadAccount(linkKey.publicKey()).then(() => 'exists', () => 'merged'), 'merged')
const sponsorAfter = await server.loadAccount(sponsorPublicKey)
// Both tranche balances (2 claimants each) released, and each round's temporary account and trustline came back on
// merge. The one entry still sponsored is the recipient's new USDC trustline, which round 1 opened for them by design.
const recipientTrustline = (await server.loadAccount(recipient.publicKey())).balances.find((b) => 'asset_issuer' in b && b.asset_issuer === usdc.getIssuer()) as { sponsor?: string } | undefined
const recipientSponsored = recipientTrustline?.sponsor === sponsorPublicKey ? 1 : 0
assert.equal(sponsorFunded.num_sponsoring - sponsorAfter.num_sponsoring, 4 - recipientSponsored, 'sponsored reserve released except the recipient trustline')
assert.equal(JSON.stringify(await resolveLink(linkKey.publicKey())), JSON.stringify(unavailableLink()))

const output = {
  status: 'PASS', checkedAt: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, network: 'testnet',
  asset: `USDC:${usdc.getIssuer()}`, assetQualification: 'official Testnet USDC (Circle issuer), bought on the Testnet DEX',
  wallet: 'disposable Node signers; not wallet UI acceptance',
  path: 'registerLinks -> prepareBatch -> submitBatch -> confirmOne; then prepareMaterialise -> submitClaim(materialise) -> prepareClaim -> submitClaim(claim), local database',
  sender: sender.publicKey(), sponsor: sponsorPublicKey, recipient: recipient.publicKey(), linkPublicKey: linkKey.publicKey(),
  tranches: tranches.map((t) => ({ tranche: t.index, balanceId: t.balanceId, amount: t.amount.toString(), unlockAt: t.unlockAt?.toISOString() ?? null })),
  refusals, rounds: [{ round: 1, ...round1 }, { round: 2, ...round2 }],
  sponsorReserve: { numSponsoringAfterFunding: sponsorFunded.num_sponsoring, numSponsoringAfterClaims: sponsorAfter.num_sponsoring, stillSponsored: recipientSponsored ? 'recipient USDC trustline (opened by round 1)' : 'none' },
  transactions,
}
if (process.env.TESTNET_RESULT_FILE) writeFileSync(process.env.TESTNET_RESULT_FILE, JSON.stringify(output, null, 2) + '\n')
console.log(JSON.stringify({ status: output.status, refusals, transactions }, null, 2))
await prisma.$disconnect()
process.exit(0)
