/**
 * The `batch-confirm` consumer. SPEC.md §7.1.
 *
 * Runs after a batch is submitted: waits for the transaction to appear in a
 * closed ledger, takes the balance IDs the LEDGER assigned out of the result
 * XDR, confirms each balance actually exists, then marks the links ACTIVE.
 *
 * AGENT.md §4.2 — the chain is authoritative. Nothing here trusts the database
 * or the client about whether money moved; the database is updated from what
 * Horizon reports, and a disagreement resolves in the chain's favour.
 */
import { Worker, type Job } from 'bullmq'
import { contextFromCarrier, withSpan, SpanKind } from '@/lib/observability/tracing'
import { logger } from '@/lib/config/logger'
import { prisma } from '@/lib/db/client'
import { QUEUE, queueConnection } from '@/lib/queue/connection'
import type { BatchConfirmJob } from '@/lib/queue/batch-confirm'
import { confirmBatch, markBatchFailed } from '@/lib/api/batches'
import { LINK_ORDER } from '@/lib/api/link-order'
import { balanceCount, balanceIdsFromResultXdr, balanceIdsOf } from '@/lib/stellar/batch'
import { horizon } from '@/lib/stellar/horizon'
import { Transaction, TransactionBuilder } from '@stellar/stellar-sdk'
import { env } from '@/lib/config/env'
import { stellarContextProblem } from '@/lib/stellar/context'

/**
 * Processes one batch.
 *
 * Idempotent in both directions: a batch already CONFIRMED or FAILED returns
 * immediately, and a transaction Horizon has not indexed yet throws so BullMQ
 * retries rather than concluding it failed. "Not found yet" and "did not
 * happen" are different answers, and treating the first as the second would
 * mark real, funded links FAILED.
 */
export async function confirmOne(batchId: string): Promise<'confirmed' | 'failed' | 'already-settled'> {
  const batch = await prisma.batch.findUnique({
    where: { id: batchId },
    select: {
      id: true, campaignId: true, sequence: true, status: true, transactionHash: true, submittedXdr: true,
      campaign: { select: { network: true, sponsorPublicKey: true } },
      links: {
        select: { id: true, ephemeralPublicKey: true, recipientPublicKey: true, amount: true, tranches: { select: { index: true, amount: true, unlockAt: true, expiresAt: true }, orderBy: { index: 'asc' } } },
        orderBy: LINK_ORDER,
      },
    },
  })
  if (!batch) throw new Error(`batch ${batchId} no longer exists`)
  if (batch.status === 'CONFIRMED' || batch.status === 'FAILED') return 'already-settled'
  if (!batch.transactionHash) throw new Error(`batch ${batchId} is ${batch.status} with no transaction hash`)
  const contextProblem = await stellarContextProblem(batch.campaign)
  if (contextProblem) throw new Error(contextProblem)

  let transaction
  try {
    transaction = await horizon().transactions().transaction(batch.transactionHash).call()
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status
    if (status === 404 && batch.submittedXdr) {
      // Resending the identical signed envelope cannot create a second funding.
      // Do not replace it with a new sequence when the first response was lost.
      const saved = TransactionBuilder.fromXDR(batch.submittedXdr, env.NETWORK_PASSPHRASE)
      if (!(saved instanceof Transaction) || saved.hash().toString('hex') !== batch.transactionHash) {
        throw new Error('The stored funding envelope does not match its recorded hash.')
      }
      const maxTime = Number(saved.timeBounds?.maxTime ?? 0)
      if (maxTime > 0 && maxTime <= Date.now() / 1000) {
        const ledgers = await horizon().ledgers().order('desc').limit(1).call()
        const closedAt = Date.parse(ledgers.records[0]?.closed_at ?? '') / 1000
        if (closedAt > maxTime) {
          // Hash lookup after the closed-ledger bound is required before
          // releasing a source reserved by an uncertain funding submission.
          try { transaction = await horizon().transactions().transaction(batch.transactionHash).call() }
          catch (lookupError) {
            if ((lookupError as { response?: { status?: number } }).response?.status !== 404) throw lookupError
            await markBatchFailed(batch.id, batch.campaignId, 'tx_too_late')
            return 'failed'
          }
        }
        if (!transaction) throw error
      } else {
        await horizon().submitTransaction(saved)
      }
    }
    if (!transaction) throw error // Confirmation still requires a closed-ledger read on the next attempt.
  }

  if (!transaction.successful) {
    // In a closed ledger and rejected. This one is settled, not pending.
    await markBatchFailed(batch.id, batch.campaignId, 'tx_failed')
    logger.error({ batchId, sequence: batch.sequence, hash: batch.transactionHash }, 'batch failed on ledger')
    return 'failed'
  }

  const balanceIds = balanceIdsFromResultXdr(transaction.result_xdr)

  const expectedCount = batch.links.reduce((sum, link) => sum + balanceCount(link), 0)
  if (balanceIds.length !== expectedCount) {
    throw new Error(
      `batch ${batchId}: ledger reported ${balanceIds.length} balances for ${expectedCount} expected (${batch.links.length} links)`,
    )
  }

  /*
   * The mapping is DERIVED FROM THE LEDGER, not from list position.
   *
   * Operation index i produced balance i, and link i signed operation i — so
   * pairing by index is correct as long as two separate queries agree about
   * what "link i" is. That is an assumption about ordering, and the cost of it
   * being wrong is a link marked ACTIVE against a balance only somebody else's
   * ephemeral key can claim: the recipient's claim fails, and the database is
   * confidently wrong about which balance is which.
   *
   * So the balance is fetched — which this already did, to prove existence —
   * and matched to the link whose ephemeral key is actually one of its
   * claimants. AGENT.md §4.2: the chain is authoritative, and it is the chain
   * that knows who can claim what. A count check cannot see a permutation;
   * this can.
   */
  const balances = await Promise.all(
    balanceIds.map((balanceId) => horizon().claimableBalances().claimableBalance(balanceId).call()),
  )

  /*
   * Assigned wallets and vesting tranches: several balances can share one
   * claimant, so the mapping comes from the exact signed envelope (its hash
   * checked against the recorded one) by operation index, and every balance is
   * then checked on the ledger for its destination and amount.
   */
  const assigned = batch.links.some((link) => link.recipientPublicKey)
  if (assigned || batch.links.some((link) => link.tranches.length)) {
    if (!batch.submittedXdr || (assigned && batch.links.some((link) => !link.recipientPublicKey))) throw new Error('Wallet or vesting funding requires its complete signed envelope and assignments.')
    const signed = TransactionBuilder.fromXDR(batch.submittedXdr, env.NETWORK_PASSPHRASE)
    if (!(signed instanceof Transaction) || signed.hash().toString('hex') !== batch.transactionHash) throw new Error('Funding envelope hash mismatch.')
    const terms = batch.links.map((link) => ({ ...link, amount: link.amount.toString(), tranches: link.tranches.map((t) => ({ ...t, amount: t.amount.toString() })) }))
    const expected = balanceIdsOf(signed, terms)
    const seen = new Map(balances.map((balance) => [balance.id, balance]))
    const creates = signed.operations.filter((op) => op.type === 'createClaimableBalance')
    const byId = new Map(batch.links.map((link) => [link.id, link]))
    for (const [index, pair] of expected.entries()) {
      const balance = seen.get(pair.balanceId)
      const link = byId.get(pair.linkId)!
      const destination = link.recipientPublicKey ?? link.ephemeralPublicKey
      const amount = pair.trancheIndex === undefined ? link.amount : link.tranches.find((t) => t.index === pair.trancheIndex)?.amount
      const operation = creates[index]
      if (!balance || !amount || !operation || operation.type !== 'createClaimableBalance' ||
        operation.claimants[0]?.destination !== destination ||
        balance.claimants[0]?.destination !== destination ||
        balance.amount !== amount.toFixed(7)) throw new Error('Funding does not match its registered recipient, prize and schedule.')
    }
    await confirmBatch(batch.id, batch.campaignId, expected)
    logger.info({ batchId, sequence: batch.sequence, links: expected.length }, 'batch confirmed')
    return 'confirmed'
  }

  const byEphemeralKey = new Map(batch.links.map((link) => [link.ephemeralPublicKey, link.id]))
  const pairs: { linkId: string; balanceId: string }[] = []

  for (const balance of balances) {
    const claimant = balance.claimants
      .map((c) => c.destination)
      .find((destination) => byEphemeralKey.has(destination))

    if (!claimant) {
      throw new Error(
        `batch ${batchId}: balance ${balance.id} names no ephemeral key belonging to this batch`,
      )
    }

    pairs.push({ linkId: byEphemeralKey.get(claimant)!, balanceId: balance.id })
    // Each link claims exactly one balance; a second match would mean two
    // balances were created for one recipient, which is not a thing to guess at.
    byEphemeralKey.delete(claimant)
  }

  if (byEphemeralKey.size > 0) {
    throw new Error(
      `batch ${batchId}: ${byEphemeralKey.size} link(s) have no balance on the ledger`,
    )
  }

  await confirmBatch(batch.id, batch.campaignId, pairs)
  logger.info({ batchId, sequence: batch.sequence, links: pairs.length }, 'batch confirmed')
  return 'confirmed'
}

export function startBatchConfirmWorker(): Worker<BatchConfirmJob> {
  const worker = new Worker<BatchConfirmJob>(
    QUEUE.batchConfirm,
    async (job: Job<BatchConfirmJob>) =>
      // A child of the submit request's trace when the job carries one (#53).
      withSpan('job.batch-confirm', { queue: QUEUE.batchConfirm, batchId: job.data.batchId, attempt: job.attemptsMade + 1 }, () => confirmOne(job.data.batchId), {
        kind: SpanKind.CONSUMER,
        parent: contextFromCarrier(job.data.trace),
      }),
    { connection: queueConnection(), concurrency: 4 },
  )

  worker.on('failed', (job, error) => {
    logger.warn(
      { batchId: job?.data.batchId, attempt: job?.attemptsMade, reason: error.message },
      'batch-confirm attempt failed',
    )
  })

  return worker
}
