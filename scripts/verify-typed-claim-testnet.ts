/**
 * `LIVE_TESTNET_PROTOCOL=1 pnpm verify:typed-claim-testnet` — opt-in Testnet
 * run of the typed-address claim (#163, SOW feature 9) through the
 * application's own claim path, against a local database and the official
 * Testnet USDC.
 *
 * One open link of 1 USDC:
 *   1. a typed address with no USDC trustline, and one that does not exist,
 *      are refused at TX1's prepare (`recipient-unready`), nothing built;
 *   2. a typed address that holds the USDC trustline claims: TX1, then a TX2
 *      that needs no recipient signature (signed by the sponsor and the link
 *      key only), and the USDC arrives.
 *
 * Disposable Friendbot accounts sign in this process (no wallet UI, no
 * operator keys). The output holds public keys and hashes only.
 * Needs DATABASE_URL (a migrated, disposable database) and REDIS_URL.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import Decimal from 'decimal.js'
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
const { prepareMaterialise, prepareClaim, submitClaim } = await import('../src/lib/api/claims')
const { stellarMetadata } = await import('../src/lib/stellar/network')

const server = new Horizon.Server(TESTNET_HORIZON)
const usdc = new Asset('USDC', stellarMetadata('testnet').defaultAsset.assetIssuer)
const sponsorPublicKey = process.env.SPONSOR_PUBLIC_KEY!
const sender = Keypair.random()
const recipient = Keypair.random() // funded, holds the USDC trustline: may be typed
const noTrustline = Keypair.random() // funded, no USDC trustline: refused
const unfunded = Keypair.random() // not on the ledger: refused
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

async function record(stage: string, hash: string) {
  const tx = await server.transactions().transaction(hash).call()
  transactions.push({ stage, hash, ledger: tx.ledger_attr, successful: tx.successful })
}

const signAsLink = (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction
  tx.sign(linkKey)
  return tx
}

async function expectRefused(stage: string, address: string, pattern: RegExp) {
  const refused = await prepareMaterialise(linkKey.publicKey(), address)
  assert(refused.kind === 'conflict' && refused.reason === 'recipient-unready' && pattern.test(refused.detail), `${stage}: ${JSON.stringify(refused)}`)
  refusals.push({ stage, reason: refused.reason, detail: refused.detail })
  const attempts = await prisma.ledgerAttempt.count({ where: { campaignId: campaign.id, OR: [{ scope: { startsWith: 'materialise:' } }, { scope: { startsWith: 'claim:' } }] } })
  assert.equal(attempts, 0, 'a refused typed address prepares nothing')
  assert.equal(await server.loadAccount(linkKey.publicKey()).then(() => 'exists', () => 'absent'), 'absent', 'no TX1 on the ledger')
}

console.log('1. Disposable Testnet accounts and official Testnet USDC')
await Promise.all([sender, recipient, noTrustline].map((k) => friendbot(k.publicKey())).concat(friendbot(sponsorPublicKey)))
await submit('sender trustline and DEX purchase', sender, (b) =>
  b.addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '500', destination: sender.publicKey(), destAsset: usdc, destAmount: '1', path: [] })))
await submit('recipient adds the USDC trustline in its own wallet (before the claim)', recipient, (b) => b.addOperation(Operation.changeTrust({ asset: usdc })))

console.log('2. An open link of 1 USDC')
const user = await prisma.user.create({ data: { username: `typed-claim-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
const organizationId = await personalOrg(prisma, user.id)
const campaign = await prisma.campaign.create({
  data: {
    userId: user.id, organizationId, name: 'Typed-address claim Testnet run', network: 'testnet', senderPublicKey: sender.publicKey(),
    assetCode: 'USDC', assetIssuer: usdc.getIssuer(), amountPerLink: '1', linkCount: 1, expiresAt: new Date(Date.now() + 2 * 86_400_000),
    claimPolicy: 'OPEN', fundingMode: 'SPONSORED', sponsorPublicKey, csvExportedAt: new Date(), status: 'DRAFT',
  },
  select: { id: true },
})
const registered = await registerLinks(campaign.id, organizationId, [linkKey.publicKey()], ['typed'], undefined, ['1'])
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
await record('funding (app path, sponsored)', funded.value.transactionHash)

console.log('3. Typed addresses that cannot receive are refused before TX1')
await expectRefused('typed address without a USDC trustline', noTrustline.publicKey(), /no USDC trustline/)
await expectRefused('typed address that does not exist', unfunded.publicKey(), /does not exist/)

console.log('4. A typed address that holds the USDC trustline claims with no recipient signature')
const before = usdcOf(await server.loadAccount(recipient.publicKey()))
const materialise = await prepareMaterialise(linkKey.publicKey(), recipient.publicKey())
assert.equal(materialise.kind, 'ok', JSON.stringify(materialise))
if (materialise.kind !== 'ok' || !materialise.value.xdr) throw new Error('TX1 expected')
const tx1 = await submitClaim(linkKey.publicKey(), signAsLink(materialise.value.xdr).toXDR(), 'materialise')
assert.equal(tx1.kind, 'ok', JSON.stringify(tx1))
if (tx1.kind === 'ok') await record('TX1 (temporary account)', tx1.value.hash)
let tx2Hash = '', operations = 0
for (let attempt = 0; ; attempt += 1) {
  const plan = await prepareClaim(linkKey.publicKey(), recipient.publicKey(), undefined, undefined, undefined, true)
  if (plan.kind === 'conflict' && plan.reason === 'not-ready' && attempt < 12) { await sleep(3000); continue }
  assert.equal(plan.kind, 'ok', JSON.stringify(plan))
  if (plan.kind !== 'ok') throw new Error('unreachable')
  assert.equal(plan.value.needsRecipientSignature, false, 'a typed address is never asked to sign')
  operations = plan.value.operations
  const sent = await submitClaim(linkKey.publicKey(), signAsLink(plan.value.xdr).toXDR(), 'claim')
  assert.equal(sent.kind, 'ok', JSON.stringify(sent))
  if (sent.kind !== 'ok') throw new Error('unreachable')
  tx2Hash = sent.value.hash
  await record('TX2 (claim to the typed address; sponsor and link key sign)', tx2Hash)
  break
}
const tx2 = TransactionBuilder.fromXDR((await server.transactions().transaction(tx2Hash).call()).envelope_xdr, Networks.TESTNET) as Transaction
assert(!tx2.operations.some((op) => op.source === recipient.publicKey()), 'no operation is sourced by the typed address')
const after = usdcOf(await server.loadAccount(recipient.publicKey()))
assert.equal(new Decimal(after ?? '0').minus(before ?? '0').toFixed(), '1')
const link = await prisma.claimLink.findFirstOrThrow({ where: { campaignId: campaign.id }, select: { status: true, claimedBy: true, claimTxHash: true } })
assert.equal(link.status, 'CLAIMED')
assert.equal(link.claimedBy, recipient.publicKey())

const output = {
  status: 'PASS', checkedAt: new Date().toISOString(), commit: process.env.GIT_COMMIT ?? null, network: 'testnet',
  asset: `USDC:${usdc.getIssuer()}`, assetQualification: 'official Testnet USDC (Circle issuer), bought on the Testnet DEX',
  wallet: 'disposable Node signers; not wallet UI acceptance',
  path: 'registerLinks -> prepareBatch -> submitBatch -> confirmOne; prepareMaterialise(typed) -> submitClaim(materialise) -> prepareClaim(typed) -> submitClaim(claim), local database',
  sender: sender.publicKey(), sponsor: sponsorPublicKey, linkPublicKey: linkKey.publicKey(),
  typedRecipient: recipient.publicKey(), refusedNoTrustline: noTrustline.publicKey(), refusedUnfunded: unfunded.publicKey(),
  refusals, claim: { hash: tx2Hash, operations, recipientSigned: false, usdcBefore: before, usdcAfter: after, link },
  transactions,
}
console.log(JSON.stringify(output, null, 2))
if (process.env.TESTNET_RESULT_FILE) writeFileSync(process.env.TESTNET_RESULT_FILE, JSON.stringify(output, null, 2) + '\n')
await prisma.$disconnect()
