/**
 * Decorative: the "x of y claimed" text beside it carries the value.
 * Bucketed classes, not an inline width, because the CSP refuses style attributes.
 * Rounded down, so the bar is only full when everyone has claimed.
 */
export function ClaimedBar({ claimed, total }: { claimed: number; total: number }) {
  const percent = total > 0 ? Math.min(100, (claimed / total) * 100) : 0
  const step = claimed > 0 ? Math.max(5, Math.floor(percent / 5) * 5) : 0
  return (
    <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[#e8f0ec]">
      <div className={`h-2 bg-[#e39459] progress-${step}`} />
    </div>
  )
}
