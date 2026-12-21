/**
 * The browser's side of paying a campaign batch by batch, shared by the wizard
 * and by Finish paying on the campaign page. The server decides which batch is
 * next, so neither can pay one twice.
 */
/**
 * The server refused to hand over an envelope — a screening hold or block,
 * a missing approval, an unfunded sender. Its `detail` is written for the
 * sender and is shown as-is; nothing about it is a wallet error.
 */
export class PrepareRefused extends Error {}

export async function prepareBatch(campaignId: string): Promise<{ sequence: number; xdr: string } | null> {
  const response = await fetch(`/api/campaigns/${campaignId}/batches/prepare`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  if (response.status === 409) throw new PrepareRefused((await problemDetail(response)) ?? 'This campaign cannot be signed right now.')
  if (!response.ok) throw new PrepareRefused((await problemDetail(response)) ?? 'The batch could not be prepared. No new signing request was made.')
  const body = await response.json()
  return { sequence: body.sequence, xdr: body.xdr }
}

/** Do not request another sequence while the preceding payment is uncertain. */
export async function waitForBatchConfirmation(campaignId: string, sequence: number): Promise<void> {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const response = await fetch(`/api/campaigns/${campaignId}/batches`, { cache: 'no-store' })
    if (!response.ok) throw new Error('The batch was submitted, but its status could not be checked. Keep your links file and check the campaign before retrying.')
    const body = await response.json() as { batches: { sequence: number; status: string; errorCode: string | null }[] }
    const batch = body.batches.find((b) => b.sequence === sequence)
    if (batch?.status === 'CONFIRMED') return
    if (batch?.status === 'FAILED') throw new Error(`The network rejected batch ${sequence}: ${batch.errorCode ?? 'transaction failed'}. Earlier funded links are preserved.`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  throw new Error('The batch is still awaiting ledger confirmation. Keep your links file and check the campaign before retrying or sharing links.')
}

export async function problemDetail(response: Response): Promise<string | null> {
  const body = await response.json().catch(() => null)
  return body?.detail ?? body?.errors?.[0]?.message ?? null
}

export interface FundingBatch { sequence: number; status: string; errorCode: string | null }

export async function fundingBatches(campaignId: string): Promise<FundingBatch[]> {
  const response = await fetch(`/api/campaigns/${campaignId}/batches`, { cache: 'no-store' })
  if (!response.ok) throw new PrepareRefused('The payment status could not be checked. Nothing new was paid. Try again.')
  return ((await response.json()) as { batches: FundingBatch[] }).batches
}

/** Failed batches never reached the ledger; this clears them so they can be prepared again. */
export async function reopenFailedBatches(campaignId: string): Promise<void> {
  const response = await fetch(`/api/campaigns/${campaignId}/batches/retry`, { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() } })
  if (!response.ok) throw new PrepareRefused((await problemDetail(response)) ?? 'The failed payment could not be tried again.')
}
