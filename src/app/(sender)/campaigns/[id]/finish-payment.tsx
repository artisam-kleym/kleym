'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui'
import { useStepUp } from '@/components/mfa/use-step-up'
import { PrepareRefused, fundingBatches, prepareBatch, reopenFailedBatches, waitForBatchConfirmation } from '@/lib/campaign/funding-batches'
import { submitFundingBatch } from '@/lib/campaign/funding-submit'
import { holdWalletHandoff } from '@/lib/wallet/handoff'
import { connectWallet, signEnvelope, walletErrorMessage } from '@/lib/wallet/signing'

/**
 * Finishes a payment that stopped halfway: a closed tab, a declined approval, a
 * batch the network rejected. A payment already sent is settled first, and the
 * server only ever prepares a batch that has not been paid.
 */
export function FinishPayment({ campaignId, network, senderPublicKey, unpaid, linkCount, amount, saved, canUnlock }: {
  campaignId: string
  network: 'testnet' | 'public'
  senderPublicKey: string
  unpaid: number
  linkCount: number
  /** What the remaining links cost, with its asset. */
  amount: string
  /** The links file is on record as saved; the server refuses payment without it. */
  saved: boolean
  canUnlock: boolean
}) {
  const router = useRouter()
  const stepUp = useStepUp()
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  const busy = status !== null
  useEffect(() => { if (busy) return holdWalletHandoff() }, [busy])

  async function pay() {
    if (running.current) return
    running.current = true
    setError(null)
    try {
      if (!(await stepUp.ensure())) return
      setStatus('Checking what is already paid…')
      let batches = await fundingBatches(campaignId)
      const sent = batches.find((batch) => batch.status === 'SUBMITTED')
      if (sent) {
        await waitForBatchConfirmation(campaignId, sent.sequence)
        batches = await fundingBatches(campaignId)
      }
      if (batches.some((batch) => batch.status === 'FAILED')) await reopenFailedBatches(campaignId)

      let connected = false
      while (batches.length === 0 || batches.some((batch) => batch.status !== 'CONFIRMED')) {
        if (!connected) {
          setStatus('Connecting your wallet…')
          const address = await connectWallet(network, { reuseSession: true })
          if (address !== senderPublicKey) {
            throw new PrepareRefused(`That is a different wallet. Switch to ${senderPublicKey.slice(0, 4)}…${senderPublicKey.slice(-4)}, the one this campaign started with.`)
          }
          connected = true
        }
        const prepared = await prepareBatch(campaignId)
        if (!prepared) break
        setStatus('Approve the payment in your wallet…')
        const signedXdr = await signEnvelope(prepared.xdr, network, senderPublicKey)
        setStatus('Waiting for the network to confirm…')
        await submitFundingBatch({ campaignId, sequence: prepared.sequence, signedXdr, network })
        await waitForBatchConfirmation(campaignId, prepared.sequence)
        batches = await fundingBatches(campaignId)
      }
    } catch (caught) {
      setError(caught instanceof PrepareRefused ? caught.message : await walletErrorMessage(caught))
    } finally {
      running.current = false
      setStatus(null)
      // Some batches may have gone through even when a later one did not.
      router.refresh()
    }
  }

  const them = unpaid === 1 ? 'it' : 'them'
  return (
    <section aria-labelledby="unpaid-heading" className="rounded-xl bg-[#fcf1e2] px-lg py-md" data-testid="finish-payment">
      <div className="flex flex-wrap items-center justify-between gap-md">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h2 id="unpaid-heading" className="text-body-md font-bold text-on-surface">{unpaid} of {linkCount} {linkCount === 1 ? 'link has' : 'links have'} no money in {them}</h2>
          <p className="text-on-surface">
            {saved
              ? `Do not send ${them} yet. Pay ${amount} to finish.${unpaid < linkCount ? ' You are not charged again for the others.' : ''}`
              : canUnlock
                ? 'First press Download links, so you have them before any money moves. Then you can pay here.'
                : `Do not send ${them}. This campaign cannot be paid from here. Make a new one with Send prizes.`}
          </p>
        </div>
        {saved && (
          <Button type="button" onClick={() => void pay()} disabled={busy} aria-busy={busy} data-testid="finish-paying">
            {busy ? 'Paying…' : 'Finish paying'}
          </Button>
        )}
      </div>
      {status && <p role="status" className="mt-sm text-on-surface-variant">{status}</p>}
      {stepUp.panel}
      {error && <p role="alert" className="mt-sm text-error">{error}</p>}
    </section>
  )
}
