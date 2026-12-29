/**
 * `LIVE_TESTNET_PROTOCOL=1 pnpm verify:vesting-reconcile-testnet` — opt-in
 * Testnet run of split-prize reconciliation (D1, #162) against the real ledger
 * and Horizon's operation history, with the live readers reconciliation uses.
 *
 * One open link in two parts (part 2 unlocks a few minutes after funding):
 *   1. part 1 is claimed OUTSIDE Kleym (the link key, as its own account,
 *      claims the balance directly); reconciliation records it CLAIMED with
 *      the ledger's hash and keeps the link live;
 *   2. part 2 is claimed outside Kleym too; reconciliation completes the link
 *      under the last claim, with the claimant the ledger names.
 *
 * Disposable Friendbot accounts only; output holds public keys and hashes.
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
const { reconcileCampaign } = await import('../src/lib/api/reconcile')
const { stellarMetadata } = await import('../src/lib/stellar/network')

const server = new Horizon.Server(TESTNET_HORIZON)
const usdc = new Asset('USDC', stellarMetadata('testnet').defaultAsset.assetIssuer)
const sponsorPublicKey = process.env.SPONSOR_PUBLIC_KEY!
const sender = Keypair.random()
const linkKey = Keypair.random()
const transactions: { stage: string; hash: string; ledger: number | null; successful: boolean; resultCode?: string }[] = []
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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

async function record(stage: string, hash: string) {
  const tx = await server.transactions().transaction(hash).call()
  transactions.push({ stage, hash, ledger: tx.ledger_attr, successful: tx.successful })
}

async function waitForLedgerTime(at: Date) {
  for (;;) {
    const latest = (await server.ledgers().order('desc').limit(1).call()).records[0]!
    if (Date.parse(latest.closed_at) >= Math.floor(at.getTime() / 1000) * 1000 + 1000) return
    await sleep(5000)
  }
}

/** Reconciles until the part's claim operation is indexed (Horizon trails the ledger by seconds). */
async function reconcileUntil(done: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const report = await reconcileCampaign(campaign.id)
    if (await done()) return report
    await sleep(5000)
  }
  throw new Error('reconciliation did not record the claim')
}

console.log('1. Disposable Testnet accounts and official Testnet USDC')
await Promise.all([sender, linkKey].map((k) => friendbot(k.publicKey())).concat(friendbot(sponsorPublicKey)))
await submit('sender trustline and DEX purchase', sender, (b) =>
  b.addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '500', destination: sender.publicKey(), destAsset: usdc, destAmount: '2', path: [] })))
await submit('link key account trusts USDC (outside Kleym)', linkKey, (b) => b.addOperation(Operation.changeTrust({ asset: usdc })))

console.log('2. An open link in two parts: part 1 claimable from funding, part 2 a few minutes later')
const user = await prisma.user.create({ data: { username: `vesting-reconcile-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
const organizationId = await personalOrg(prisma, user.id)
const campaignExpiresAt = new Date(Date.now() + 2 * 86_400_000)
const campaign = await prisma.campaign.create({
  data: {
    userId: user.id, organizationId, name: 'D1 vesting reconcile Testnet run', network: 'testnet', senderPublicKey: sender.publicKey(),
    assetCode: 'USDC', assetIssuer: usdc.getIssuer(), amountPerLink: '1.5', linkCount: 1, expiresAt: campaignExpiresAt,
    claimPolicy: 'OPEN', fundingMode: 'SPONSORED', sponsorPublicKey, csvExportedAt: new Date(), status: 'DRAFT',
  },
  select: { id: true },
})
const secondUnlock = new Date(Date.now() + 3 * 60_000)
const schedule = [
  { amount: '1', expiresAt: campaignExpiresAt.toISOString() },
  { amount: '0.5', unlockAt: secondUnlock.toISOString(), expiresAt: campaignExpiresAt.toISOString() },
]
const registered = await registerLinks(campaign.id, organizationId, [linkKey.publicKey()], ['vesting'], undefined, ['1.5'], undefined, undefined, undefined, [schedule])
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
const parts = await prisma.claimTranche.findMany({ where: { link: { campaignId: campaign.id } }, orderBy: { index: 'asc' }, select: { id: true, index: true, balanceId: true, amount: true } })
const link = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { id: true } })

async function claimOutside(index: number) {
  const part = parts[index - 1]!
  const before = transactions.length
  await submit(`part ${index} claimed outside Kleym (link key signs claimClaimableBalance)`, linkKey, (b) => b.addOperation(Operation.claimClaimableBalance({ balanceId: part.balanceId! })))
  return transactions[before]!.hash
}

console.log('3. Part 1 is claimed outside Kleym; reconciliation records it from the ledger')
const hash1 = await claimOutside(1)
const report1 = await reconcileUntil(async () => (await prisma.claimTranche.findUniqueOrThrow({ where: { id: parts[0]!.id } })).status === 'CLAIMED')
const part1 = await prisma.claimTranche.findUniqueOrThrow({ where: { id: parts[0]!.id }, select: { status: true, claimTxHash: true, claimedAt: true } })
assert.equal(part1.claimTxHash, hash1)
const afterPart1 = await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id }, select: { status: true } })
assert.equal(afterPart1.status, 'ACTIVE')
const finding1 = await prisma.reconciliationFinding.findFirstOrThrow({ where: { linkId: link.id, kind: 'claimed_on_chain', resolvedAt: null }, select: { detail: true } })

console.log('4. Part 2 is claimed outside Kleym too; reconciliation completes the link')
await waitForLedgerTime(secondUnlock)
const hash2 = await claimOutside(2)
await reconcileUntil(async () => (await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id } })).status === 'CLAIMED')
const done = await prisma.claimLink.findUniqueOrThrow({ where: { id: link.id }, select: { status: true, claimTxHash: true, claimedBy: true, deliveredAmount: true, claimedAt: true } })
assert.equal(done.claimTxHash, hash2)
assert.equal(done.claimedBy, linkKey.publicKey())
assert.equal(done.deliveredAmount?.toString(), '1.5')
const again = await reconcileCampaign(campaign.id)
assert.equal(again.corrected, 0)

const output = {
  status: 'PASS', checkedAt: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, network: 'testnet',
  asset: `USDC:${usdc.getIssuer()}`, assetQualification: 'official Testnet USDC (Circle issuer), bought on the Testnet DEX',
  wallet: 'disposable Node signers; not wallet UI acceptance',
  path: 'registerLinks -> prepareBatch -> submitBatch -> confirmOne; claims outside Kleym signed by the link key; reconcileCampaign with the live ledger readers, local database',
  sender: sender.publicKey(), sponsor: sponsorPublicKey, linkPublicKey: linkKey.publicKey(),
  parts: parts.map((p) => ({ part: p.index, balanceId: p.balanceId, amount: p.amount.toString() })),
  reconcile: {
    afterPart1: { corrected: report1.corrected, part1: { status: part1.status, claimTxHash: part1.claimTxHash, claimedAt: part1.claimedAt }, link: afterPart1.status, finding: finding1.detail },
    afterPart2: { link: done.status, claimTxHash: done.claimTxHash, claimedBy: done.claimedBy, deliveredAmount: done.deliveredAmount?.toString(), claimedAt: done.claimedAt },
    rerun: { corrected: again.corrected },
  },
  transactions,
}
console.log(JSON.stringify(output, null, 2))
if (process.env.TESTNET_RESULT_FILE) writeFileSync(process.env.TESTNET_RESULT_FILE, JSON.stringify(output, null, 2) + '\n')
await prisma.$disconnect()
