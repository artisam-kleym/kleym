'use client'

import { useStepUp } from '@/components/mfa/use-step-up'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Decimal from 'decimal.js'
import { Button, WarningPanel } from '@/components/ui'
import { connectWallet, signEnvelope, walletErrorMessage } from '@/lib/wallet/signing'
import { useExpired } from '@/lib/campaign/use-expired'
import { explorerTxUrl } from '@/lib/stellar/explorer'

/**
 * Reclaim, with the confirmation BRAND.md §5.7 reserves a warning panel for.
 *
 * Organizers read "Get it back" throughout; code and docs say reclaim. The name
 * stays constant through the flow (BRAND.md §8).
 */
type Phase = 'idle' | 'confirming' | 'reclaiming' | 'reclaimed'

interface Done {
  transactionHash: string
  amount: string
  balanceCount: number
}

export function ReclaimPanel({
  campaignId,
  network,
  senderPublicKey,
  assetCode,
  expiresAt,
  expired: serverExpired,
  outstanding,
  outstandingAmount,
  alreadyReclaimed,
  sponsored = false,
  canRenew = false,
  split = false,
}: {
  campaignId: string
  network: 'testnet' | 'public'
  senderPublicKey: string
  assetCode: string
  expiresAt: string
  /**
   * The initial server snapshot hydrates unchanged. After hydration the UI
   * observes the deadline; server/ledger checks remain authoritative.
   */
  expired: boolean
  outstanding: number
  /** The database's sum; the ledger decides what is really returned. */
  outstandingAmount: string
  alreadyReclaimed: Done[]
  sponsored?: boolean
  /** The returned money can fund a new round (#78); the renewal page checks the ledger itself. */
  canRenew?: boolean
  /** Prizes paid in parts: what comes back is counted in parts. */
  split?: boolean
}) {
  const expired = useExpired(expiresAt, serverExpired)
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Done[]>(alreadyReclaimed)
  const stepUp = useStepUp()

  async function post(path: string, body: unknown): Promise<Response> {
    return fetch(`/api/campaigns/${campaignId}/reclaim/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // A fresh key per attempt: a retry after a wallet rejection is a NEW
        // request, not a replay of the one the sender abandoned.
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    })
  }

  async function reclaim() {
    setError(null)
    // Step-up (#47): reclaim moves money; a fresh second factor first, if one is enrolled.
    if (!(await stepUp.ensure())) return
    setPhase('reclaiming')
    try {
      const address = await connectWallet(network, { reuseSession: true })
      if (address !== senderPublicKey) {
        setError(
          `That wallet is ${address.slice(0, 8)}…, but this campaign was funded by ${senderPublicKey.slice(0, 8)}…. Connect the wallet that paid for the prizes.`,
        )
        setPhase('idle')
        return
      }

      /*
       * Loops until the server says there is nothing left.
       *
       * Each round is one batch of at most 90 balances and one signature. The
       * server rebuilds from a live ledger query every time, so a recipient
       * claiming mid-flow shrinks the next batch rather than failing it.
       *
       * ONLY the nothing-left conflict ends the loop. `prepare` also answers
       * 409 for "not expired yet" and "the sender account does not exist on
       * this network", and both of those are things the sender has to see —
       * breaking on any 409 turned them into "nothing left to reclaim".
       */
      const collected: Done[] = []
      for (;;) {
        const prepared = await post('prepare', {})
        if (!prepared.ok) {
          const problem = await readProblem(prepared)
          if (prepared.status === 409 && problem.type?.endsWith('/conflict/nothing-left')) break
          throw new Error(problem.detail)
        }

        const plan = (await prepared.json()) as { xdr: string }
        const signedXdr = await signEnvelope(plan.xdr, network, senderPublicKey)

        const submitted = await post('submit', { signedXdr })
        if (!submitted.ok) throw new Error(await detail(submitted))
        const receipt = (await submitted.json()) as Done
        if (!collected.some((entry) => entry.transactionHash === receipt.transactionHash)) collected.push(receipt)
        // A later batch failure must not hide refunds that already landed.
        setDone((prior) => prior.some((entry) => entry.transactionHash === receipt.transactionHash) ? prior : [receipt, ...prior])
      }

      if (collected.length === 0 && done.length === 0) {
        setError('There was nothing left to get back. Every prize has been claimed or returned.')
        setPhase('idle')
        return
      }
      setPhase('reclaimed')
      router.refresh()
    } catch (caught) {
      setError(await walletErrorMessage(caught))
      setPhase('idle')
    }
  }

  // Decimal, not Number — this is money on a page the sender reads. AGENT.md §4.1.
  const reclaimedTotal = done.reduce((sum, d) => sum.plus(d.amount), new Decimal(0)).toFixed()

  const returned = done.reduce((n, d) => n + d.balanceCount, 0)
  // 'reclaimed' means the ledger said nothing is left; the counts catch up on refresh.
  const canReclaim = expired && outstanding > 0 && phase !== 'reclaimed'
  if (!canReclaim && done.length === 0) return null

  return (
    <>
      {done.length > 0 && (
        <section aria-labelledby="returned-heading" className="solid-card flex flex-wrap items-center justify-between gap-md px-lg py-md" data-testid="reclaimed">
          <div className="min-w-0">
            <h2 id="returned-heading" className="text-body-md font-bold text-on-surface">{reclaimedTotal} {assetCode} came back to your wallet</h2>
            <p className="text-label-md text-on-surface-variant">
              From {returned} {split ? 'part' : 'link'}{returned === 1 ? '' : 's'} that nobody claimed.{' '}
              {done.map((d, index) => (
                <a key={d.transactionHash} href={explorerTxUrl(network, d.transactionHash)} target="_blank" rel="noopener noreferrer" className="mr-sm inline-flex min-h-11 items-center text-primary underline underline-offset-4">
                  See payment{done.length > 1 ? ` ${index + 1}` : ''}
                </a>
              ))}
            </p>
          </div>
          {canRenew && !canReclaim && (
            <Link href={`/campaigns/new?renew=${campaignId}`} className="inline-flex min-h-11 items-center rounded-[10px] border border-outline-variant px-4 py-3 text-label-md font-semibold text-primary">
              Send it again
            </Link>
          )}
        </section>
      )}

      {canReclaim && (
        <section aria-labelledby="reclaim-heading" className="rounded-xl bg-[#fcf1e2] px-lg py-md" data-testid="reclaim-panel">
          <div className="flex flex-wrap items-center justify-between gap-md">
            <div className="min-w-0 flex-1 basis-[260px]">
              <h2 id="reclaim-heading" className="text-body-md font-bold text-on-surface">{outstandingAmount} {assetCode} wasn’t claimed</h2>
              <p className="text-on-surface">The deadline has passed, so you can take it back. It does not come back by itself.</p>
            </div>
            {phase !== 'confirming' && (
              <Button type="button" onClick={() => { setError(null); setPhase('confirming') }} disabled={phase === 'reclaiming'} aria-busy={phase === 'reclaiming'} data-testid="reclaim-open">
                {phase === 'reclaiming' ? 'Getting it back…' : 'Get it back'}
              </Button>
            )}
          </div>

          {error && <p role="alert" className="mt-md text-error">{error}</p>}

          {phase === 'confirming' && (
            <div className="mt-md flex flex-col gap-md">
              <WarningPanel
                heading={split ? 'The unclaimed parts come back to you' : `${outstanding === 1 ? 'The unclaimed link stops' : `The ${outstanding} unclaimed links stop`} working`}
                consequence={split ? 'Parts already claimed stay with the people who claimed them.' : 'Anyone who still has one will not be able to claim.'}
              >
                The money goes back to the wallet that paid, {senderPublicKey.slice(0, 4)}…{senderPublicKey.slice(-4)}. If someone claimed
                in the last few minutes, you get back the rest.
              </WarningPanel>
              <p className="text-label-md text-on-surface-variant">
                You approve this in your wallet.{sponsored && ' Kleym pays the network fee, so you do not need XLM.'}
              </p>
              {stepUp.panel}
              <div className="flex flex-wrap gap-sm">
                <Button type="button" onClick={() => void reclaim()} data-testid="reclaim-confirm">Get it back</Button>
                <Button type="button" variant="tertiary" onClick={() => setPhase('idle')}>Cancel</Button>
              </div>
            </div>
          )}
        </section>
      )}

      {!canReclaim && error && <p role="alert" className="text-error">{error}</p>}
    </>
  )
}

/** The problem+json detail, or a plain fallback. */
/** problem+json, read once: `type` is the discriminator, `detail` is for the sender. */
async function readProblem(response: Response): Promise<{ type: string | null; detail: string }> {
  try {
    const body = (await response.json()) as { type?: string; detail?: string; title?: string }
    return {
      type: body.type ?? null,
      detail: body.detail ?? body.title ?? 'The money could not be returned. Try again.',
    }
  } catch {
    return { type: null, detail: 'The money could not be returned. Try again.' }
  }
}

async function detail(response: Response): Promise<string> {
  return (await readProblem(response)).detail
}
