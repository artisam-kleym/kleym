/** Read-only public Testnet receipt verification. Never loads .env, keys or private URLs. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk'

const [stage, hash, fundingHash] = process.argv.slice(2)
assert(['fund', 'claim', 'reclaim'].includes(stage), 'Specify fund, claim or reclaim')
assert(/^[a-f0-9]{64}$/.test(hash ?? ''), 'Supply only a public transaction hash')
if (stage !== 'fund') assert(/^[a-f0-9]{64}$/.test(fundingHash ?? ''), 'Supply the associated public funding hash')
const provider = 'https://horizon-testnet.stellar.org'
const sender = 'GBV6O3M2T6MEAC452TFCRJIQ7OUDD3GUZR3VXTVSME6WLQDXGFOQQY5A'
const asset = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
async function read(path, allowMissing = false) {
  const r = await fetch(provider + path, { signal: AbortSignal.timeout(15000) })
  if (allowMissing && r.status === 404) return null
  assert(r.ok, `Public ledger read failed (${r.status})`)
  return r.json()
}
assert.equal((await read('/')).network_passphrase, Networks.TESTNET, 'Wrong network identity')
const record = await read('/transactions/' + hash)
assert.equal(record.successful, true, 'Transaction did not succeed')
assert.equal(record.hash, hash)
const tx = TransactionBuilder.fromXDR(record.envelope_xdr, Networks.TESTNET)
assert('operations' in tx, 'Unexpected fee-bump envelope; inspect separately')
assert.equal(tx.hash().toString('hex'), hash, 'Decoded hash mismatch')
const operations = (await read('/transactions/' + hash + '/operations?limit=200'))._embedded.records
const signedBy = (address) => tx.signatures.some((s) => {
  try { return Keypair.fromPublicKey(address).verify(tx.hash(), s.signature()) } catch { return false }
})
const proof = { checkedAt: new Date().toISOString(), stage, network: 'testnet', hash,
  ledger: record.ledger, successful: true, source: tx.source, feeChargedStroops: String(record.fee_charged),
  operationTypes: tx.operations.map(o => o.type), publicOperations: operations,
  sourceSignatureVerified: signedBy(tx.source), writes: 0,
  limitation: 'Ledger proof; device and reviewed-wallet intent need owner evidence. No whole-release or Mainnet approval.' }
assert(proof.sourceSignatureVerified, 'Expected source master signature missing')
if (stage === 'fund') {
  assert.equal(operations.length, 5)
  assert.deepEqual(proof.operationTypes, ['beginSponsoringFutureReserves', 'createClaimableBalance', 'createClaimableBalance', 'createClaimableBalance', 'endSponsoringFutureReserves'])
  assert(signedBy(sender), 'Expected sender signature missing')
  const created = operations.map((o, index) => o.type === 'create_claimable_balance'
    ? { ...o, balance_id: tx.getClaimableBalanceId(index) } : o)
    .filter(o => o.type === 'create_claimable_balance')
  assert.equal(created.length, 3)
  assert(created.every(o => o.source_account === sender && o.asset === asset && o.amount === '1.0000000'))
  proof.balanceIds = created.map(o => o.balance_id)
  assert(proof.balanceIds.every(id => typeof id === 'string' && id.length === 72), 'Missing balance IDs')
  assert.equal(new Set(proof.balanceIds).size, 3)
  proof.senderSignatureVerified = true
  proof.createdPrincipal = '3.0000000'
  proof.balancesCurrentlyPresent = await Promise.all(proof.balanceIds.map(id => read('/claimable_balances/' + id, true)))
  // A later claim may already have consumed a balance; creation is established
  // by the immutable operations, while any still-present entry must agree.
  for (const balance of proof.balancesCurrentlyPresent.filter(Boolean)) {
    assert.equal(balance.sponsor, tx.source)
    assert.equal(balance.asset, asset)
    assert.equal(balance.amount, '1.0000000')
    const fallback = balance.claimants.find(c => c.destination === sender)
    assert(fallback?.predicate?.not?.abs_before, 'Missing sender expiry fallback')
  }
} else {
  const [fundRecord, fundOperations] = await Promise.all([
    read('/transactions/' + fundingHash), read('/transactions/' + fundingHash + '/operations?limit=200'),
  ])
  assert.equal(fundRecord.successful, true)
  const fundTx = TransactionBuilder.fromXDR(fundRecord.envelope_xdr, Networks.TESTNET)
  assert('operations' in fundTx, 'Unexpected funding envelope')
  const funded = fundOperations._embedded.records.map((o, index) => o.type === 'create_claimable_balance'
    ? { ...o, balance_id: fundTx.getClaimableBalanceId(index) } : o)
    .filter(o => o.type === 'create_claimable_balance')
  const claimed = operations.filter(o => o.type === 'claim_claimable_balance')
  assert.equal(claimed.length, 1, 'Expected exactly one consumed balance')
  const original = funded.find(o => o.balance_id === claimed[0].balance_id)
  assert(original && original.asset === asset && original.amount === '1.0000000', 'Balance does not belong to the associated 1-USDC funding run')
  proof.fundingHash = fundingHash
  proof.balanceId = original.balance_id
  proof.principal = original.amount
  proof.balanceRemoved = (await read('/claimable_balances/' + original.balance_id, true)) === null
  assert(proof.balanceRemoved)
  if (stage === 'claim') {
    assert.deepEqual(proof.operationTypes, ['claimClaimableBalance', 'payment', 'changeTrust', 'accountMerge'], 'This verifier covers the existing-trustline path only')
    const payment = operations.find(o => o.type === 'payment')
    const merge = operations.find(o => o.type === 'account_merge')
    assert(payment && payment.asset_code === 'USDC' && payment.asset_issuer === asset.split(':')[1] && payment.amount === '1.0000000')
    assert.equal(payment.source_account, claimed[0].source_account)
    assert.equal(merge.source_account, claimed[0].source_account)
    // Normal claims merge to the recipient. Only memo-bearing exchange deposits
    // merge to the sponsor: a merge carries no memo (src/lib/stellar/claim.ts).
    assert.equal(merge.into, record.memo_type === 'none' ? payment.to : tx.source)
    assert(signedBy(claimed[0].source_account), 'Expected link account signature missing')
    proof.recipient = payment.to
    proof.mergeDestination = merge.into
    proof.temporaryAccount = claimed[0].source_account
    proof.temporaryAccountRemoved = (await read('/accounts/' + proof.temporaryAccount, true)) === null
    assert(proof.temporaryAccountRemoved)
  } else {
    assert.deepEqual(proof.operationTypes, ['claimClaimableBalance'])
    assert.equal(claimed[0].source_account, sender)
    assert(signedBy(sender), 'Expected sender reclaim signature missing')
    const fallback = original.claimants.find(c => c.destination === sender)
    assert(fallback?.predicate?.not?.abs_before, 'Expected expiry fallback predicate')
    assert(Date.parse(record.created_at) >= Date.parse(fallback.predicate.not.abs_before), 'Reclaim before expiry')
    proof.senderSignatureVerified = true
  }
}
const filename = fileURLToPath(new URL(`../${stage}-receipt-${hash.slice(0, 8)}.json`, import.meta.url))
fs.writeFileSync(filename, JSON.stringify(proof, null, 2) + '\n')
console.log(JSON.stringify({ stage, hash, ledger: proof.ledger, successful: true, evidence: filename }))
