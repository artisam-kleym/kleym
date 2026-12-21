/** Blank overrides inherit the campaign default; inputs stay strings throughout. */
export function updatePrizeAmount(
  current: (string | null)[], index: number, value: string, linkCount: number,
): (string | null)[] {
  if (!Number.isInteger(index) || index < 0 || index >= linkCount) throw new Error('That prize is outside this campaign.')
  const next = Array.from({ length: Math.min(linkCount, Math.max(current.length, index + 1)) }, (_, row) => current[row] ?? null)
  next[index] = value === '' ? null : value
  return next
}

/**
 * Keeps each custom prize with its PERSON when the name list is edited, so
 * deleting the first name does not hand her prize to the second. A changed
 * name on the same line is a correction and keeps that line's prize.
 */
export function carryAmounts(before: string[], after: string[], amounts: (string | null)[]): (string | null)[] {
  if (!amounts.some((amount) => amount !== null)) return []
  const rows = new Map<string, number[]>()
  before.forEach((name, index) => rows.set(name, [...(rows.get(name) ?? []), index]))
  const kept = new Set(after)
  return after.map((name, index) => {
    const from = rows.get(name)?.shift()
    if (from !== undefined) return amounts[from] ?? null
    const renamed = before.length === after.length && !kept.has(before[index]!)
    return renamed ? amounts[index] ?? null : null
  })
}
