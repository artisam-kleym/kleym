/** Use the verifier's clock, then monotonic elapsed time; never the device wall clock. */
export function claimProofClock(serverSeconds: string | null, receivedAt: number): ((now: number) => number) | null {
  if (!serverSeconds || !/^\d{10}$/.test(serverSeconds) || !Number.isFinite(receivedAt)) return null
  const anchor = Number(serverSeconds)
  return (now) => {
    if (!Number.isFinite(now) || now < receivedAt) throw new Error('Reopen your saved claim link to refresh its timing.')
    return anchor + Math.floor((now - receivedAt) / 1000) + 90
  }
}
