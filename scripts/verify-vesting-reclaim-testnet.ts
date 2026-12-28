/**
 * `LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-reclaim-testnet` — opt-in
 * Testnet run of per-tranche reclaim (D1, #161) through the application's own
 * paths, against a local database and the official Testnet USDC.
 *
 * One open-policy link in three tranches on a campaign that expires a few
 * minutes after funding: the recipient claims tranche 1 through the claim
 * path; reclaim is refused before expiry; after expiry the sponsored reclaim
 * (sender signs) returns tranches 2 and 3 only, and a replay moves nothing.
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
const { prepareMaterialise, prepareClaim, submitClaim } = await import('../src/lib/api/claims')
const { prepareReclaim, submitReclaim } = await import('../src/lib/api/reclaim')
const { stellarMetadata } = await import('../src/lib/stellar/network')

const server = new Horizon.Server(TESTNET_HORIZON)
const usdc = new Asset('USDC', stellarMetadata('testnet').defaultAsset.assetIssuer)
const sponsorPublicKey = process.env.SPONSOR_PUBLIC_KEY!
const sender = Keypair.random()
const recipient = Keypair.random()
const linkKey = Keypair.random()
const transactions: { stage: string; hash: string; ledger: number | null; successful: boolean; resultCode?: string }[] = []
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


console.log('1. Disposable Testnet accounts and official Testnet USDC')
await Promise.all([sender, recipient].map((k) => friendbot(k.publicKey())).concat(friendbot(sponsorPublicKey)))
await submit('sender trustline and DEX purchase', sender, (b) =>
  b.addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '500', destination: sender.publicKey(), destAsset: usdc, destAmount: '3', path: [] })))

console.log('2. An open link in three tranches; the campaign expires a few minutes after funding')
const user = await prisma.user.create({ data: { username: `vesting-reclaim-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
const organizationId = await personalOrg(prisma, user.id)
const campaignExpiresAt = new Date(Math.ceil((Date.now() + 6 * 60_000) / 1000) * 1000)
const campaign = await prisma.campaign.create({
  data: {
    userId: user.id, organizationId, name: 'D1 vesting reclaim Testnet run', network: 'testnet', senderPublicKey: sender.publicKey(),
    assetCode: 'USDC', assetIssuer: usdc.getIssuer(), amountPerLink: '3', linkCount: 1, expiresAt: campaignExpiresAt,
    claimPolicy: 'OPEN', fundingMode: 'SPONSORED', sponsorPublicKey, csvExportedAt: new Date(), status: 'DRAFT',
  },
  select: { id: true },
})
const schedule = [
  { amount: '1', expiresAt: campaignExpiresAt.toISOString() },
  { amount: '1', unlockAt: new Date(Date.now() + 2 * 60_000).toISOString(), expiresAt: campaignExpiresAt.toISOString() },
  { amount: '1', unlockAt: new Date(Date.now() + 4 * 60_000).toISOString(), expiresAt: campaignExpiresAt.toISOString() },
]
const registered = await registerLinks(campaign.id, organizationId, [linkKey.publicKey()], ['vesting'], undefined, ['3'], undefined, undefined, undefined, [schedule])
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

console.log('3. The recipient claims tranche 1 through the claim path')
const round1 = await claimRound(1)
assert.deepEqual(round1.tranches, [1])

console.log('4. Reclaim before expiry is refused')
const early = await prepareReclaim(campaign.id, organizationId)
assert(early.kind === 'conflict' && early.reason === 'not-expired', JSON.stringify(early))

console.log(`5. After ${campaignExpiresAt.toISOString()}: reclaim returns tranches 2 and 3 only`)
await waitForLedgerTime(campaignExpiresAt)
const senderUsdcBefore = usdcOf(await server.loadAccount(sender.publicKey()))
const reclaim = await prepareReclaim(campaign.id, organizationId)
assert.equal(reclaim.kind, 'ok', JSON.stringify(reclaim))
if (reclaim.kind !== 'ok') throw new Error('unreachable')
const reclaimTx = TransactionBuilder.fromXDR(reclaim.value.xdr, Networks.TESTNET) as Transaction
const reclaimIds = reclaimTx.operations.map((op) => (op.type === 'claimClaimableBalance' ? op.balanceId : op.type))
assert.deepEqual([...reclaimIds].sort(), [tranches[1]!.balanceId, tranches[2]!.balanceId].sort())
reclaimTx.sign(sender)
const returned = await submitReclaim(campaign.id, organizationId, { signedXdr: reclaimTx.toXDR() })
assert.equal(returned.kind, 'ok', JSON.stringify(returned))
if (returned.kind !== 'ok') throw new Error('unreachable')
await record('reclaim of tranches 2 and 3 (sender signs, sponsor pays the fee)', returned.value.transactionHash)
const replay = await submitReclaim(campaign.id, organizationId, { signedXdr: reclaimTx.toXDR() })
assert(replay.kind === 'ok' && replay.value.replay, `replay: ${JSON.stringify(replay)}`)
const nothing = await prepareReclaim(campaign.id, organizationId)
assert(nothing.kind === 'conflict' && nothing.reason === 'nothing-left', JSON.stringify(nothing))

const rows = await prisma.claimTranche.findMany({ where: { link: { campaignId: campaign.id } }, orderBy: { index: 'asc' }, select: { index: true, status: true, claimTxHash: true, reclaimTxHash: true } })
assert.deepEqual(rows.map((t) => t.status), ['CLAIMED', 'RECLAIMED', 'RECLAIMED'])
assert.equal(rows[0]!.claimTxHash, round1.hash)
assert(rows.slice(1).every((t) => t.reclaimTxHash === returned.value.transactionHash))
const link = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { status: true, deliveredAmount: true } })
assert.equal(link.status, 'CLAIMED'); assert.equal(link.deliveredAmount?.toString(), '1')
const senderUsdcAfter = usdcOf(await server.loadAccount(sender.publicKey()))
assert.equal(new Decimal(senderUsdcAfter!).minus(senderUsdcBefore!).toFixed(7), '2.0000000')
assert.equal(usdcOf(await server.loadAccount(recipient.publicKey())), '1.0000000')
for (const t of tranches) assert.equal(await server.claimableBalances().claimableBalance(t.balanceId!).call().then(() => 'present', () => 'gone'), 'gone')

const output = {
  status: 'PASS', checkedAt: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, network: 'testnet',
  asset: `USDC:${usdc.getIssuer()}`, assetQualification: 'official Testnet USDC (Circle issuer), bought on the Testnet DEX',
  wallet: 'disposable Node signers; not wallet UI acceptance',
  path: 'registerLinks -> prepareBatch -> submitBatch -> confirmOne; claim round via prepareMaterialise/prepareClaim/submitClaim; prepareReclaim -> submitReclaim (x2), local database',
  sender: sender.publicKey(), sponsor: sponsorPublicKey, recipient: recipient.publicKey(), linkPublicKey: linkKey.publicKey(), campaignExpiresAt: campaignExpiresAt.toISOString(),
  tranches: tranches.map((t, i) => ({ tranche: t.index, balanceId: t.balanceId, amount: t.amount.toString(), unlockAt: t.unlockAt?.toISOString() ?? null, outcome: rows[i]!.status })),
  reclaim: { hash: returned.value.transactionHash, balances: reclaimIds.length, amount: returned.value.amount, replay: 'answered from the record', earlyPrepare: 'refused not-expired', afterwards: 'nothing-left' },
  senderUsdcReturned: new Decimal(senderUsdcAfter!).minus(senderUsdcBefore!).toFixed(7),
  transactions,
}
if (process.env.TESTNET_RESULT_FILE) writeFileSync(process.env.TESTNET_RESULT_FILE, JSON.stringify(output, null, 2) + '\n')
console.log(JSON.stringify({ status: output.status, reclaim: output.reclaim, transactions }, null, 2))
await prisma.$disconnect()
process.exit(0)
