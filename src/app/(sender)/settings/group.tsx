import type { ReactNode } from 'react'

/** One setting, closed until someone needs it. The summary says what it does and where it stands now. */
export function SettingsGroup({ title, hint, state, children }: { title: string; hint: string; state?: string; children: ReactNode }) {
  return (
    <details className="solid-card settings-group">
      <summary className="flex min-h-11 cursor-pointer items-center gap-md px-lg py-md">
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-on-surface">{title}</span>
          <span className="mt-xs block text-label-md text-on-surface-variant">{hint}</span>
        </span>
        {state && <span className="shrink-0 rounded-full bg-surface-container-high px-[10px] py-xs text-label-md text-on-surface-variant">{state}</span>}
      </summary>
      <div className="flex flex-col gap-md border-t border-outline-variant p-lg">{children}</div>
    </details>
  )
}
