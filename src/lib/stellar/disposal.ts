/**
 * How a claimable balance left the ledger, read from its operation history.
 * Shared by reconciliation (#12) and the split-prize settle (#162), which
 * names the claimant of a part claimed outside Kleym.
 */
import { horizon } from '@/lib/stellar/horizon'
import { ledgerSettlementTime } from '@/lib/stellar/settlement-time'

export interface BalanceDisposal {
  /** Who took it, per the ledger. Whether that is the sender is the CALLER's call, against the campaign. */
  claimant: string
  transactionHash: string
  /** Closing time of the ledger containing the disposal operation. */
  claimedAt: Date
}

/**
 * How a balance left the ledger, read from its operation history.
 *
 * SPEC.md §7.2 step 3. Returns null when the history does not answer — Horizon
 * indexes operations slightly behind the ledger, so "no claim op yet" and
 * "never claimed" look identical for a few seconds. Guessing between them is
 * how a live link gets marked CLAIMED.
 */
export type DisposalReader = (balanceId: string) => Promise<BalanceDisposal | null>

export const readDisposal: DisposalReader = async (balanceId) => {
  let operations
  try {
    operations = await horizon().operations().forClaimableBalance(balanceId).limit(200).call()
  } catch (error) {
    /*
     * A 404 here is an ANSWER, not a failure: Horizon returns one for a
     * balance it has no operation history for, which is what an ID that never
     * existed — or one not yet indexed — looks like. Left to throw, it aborted
     * the whole run, so a single unreconcilable row disabled reconciliation
     * for every other campaign. Observed against testnet, not reasoned about.
     */
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return null
    throw error
  }

  const claim = operations.records.find((record) => record.type === 'claim_claimable_balance')
  if (!claim) return null

  const claimant = (claim as unknown as { claimant?: string }).claimant
  if (!claimant) return null

  const claimedAt = ledgerSettlementTime(claim.created_at)
  if (!claimedAt) return null
  return { claimant, transactionHash: claim.transaction_hash, claimedAt }
}

