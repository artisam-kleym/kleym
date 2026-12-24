'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button, Input, LocalTime, Table, TableCell, TableHead, TableRow, WarningPanel } from '@/components/ui'

export interface SsoView {
  id: string
  handle: string
  issuer: string
  clientId: string
  scopes: string
  subjectClaim: string
  groupsClaim: string
  ssoOnly: boolean
  defaultRole: string
  mappings: { group: string; role: string }[]
}

export interface ScimTokenRow {
  id: string
  name: string
  prefix: string
  lastUsedAt: string | null
  revokedAt: string | null
}

const ROLES = ['VIEWER', 'OPERATOR', 'APPROVER', 'OWNER']

/**
 * Single sign-on and SCIM (#46), as an Owner sets them up. The client secret
 * goes to the server once and is never shown again; the SCIM token is
 * shown once, from component state. The redirect URI and SCIM base are
 * what the IdP administrator pastes on their side.
 */
export function SingleSignOn({ connection, redirectUri, scimBase, scimTokens, owner, linked, handleForLink }: {
  connection: SsoView | null
  redirectUri: string
  scimBase: string
  scimTokens: ScimTokenRow[]
  owner: boolean
  /** Whether the signed-in user already has an identity on this connection. */
  linked: boolean
  handleForLink: string | null
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState<string | null>(null)

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown> | null> {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } })
      const body = response.status === 204 ? {} : ((await response.json().catch(() => ({}))) as Record<string, unknown>)
      if (!response.ok) {
        const errors = body.errors as { path: string; message: string }[] | undefined
        throw new Error(errors?.[0] ? `${errors[0].path}: ${errors[0].message}` : ((body.detail as string | undefined) ?? 'That did not work.'))
      }
      router.refresh()
      return body
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const f = new FormData(event.currentTarget)
    const mappings = String(f.get('mappings') ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const at = l.lastIndexOf('=')
        return { group: l.slice(0, at).trim(), role: l.slice(at + 1).trim().toUpperCase() }
      })
      .filter((m) => m.group && ROLES.includes(m.role))
    const secret = String(f.get('clientSecret') ?? '')
    await call('/api/org/sso', {
      method: 'PUT',
      body: JSON.stringify({
        handle: String(f.get('handle') ?? ''), issuer: String(f.get('issuer') ?? ''), clientId: String(f.get('clientId') ?? ''),
        ...(secret ? { clientSecret: secret } : {}),
        scopes: String(f.get('scopes') ?? 'openid profile email'), subjectClaim: String(f.get('subjectClaim') ?? 'sub'), groupsClaim: String(f.get('groupsClaim') ?? 'groups'),
        ssoOnly: f.get('ssoOnly') === 'on', defaultRole: String(f.get('defaultRole') ?? 'VIEWER'), mappings,
      }),
    })
  }

  async function issueToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const element = event.currentTarget
    const name = String(new FormData(element).get('name') ?? '').trim()
    const body = await call('/api/org/sso/scim-tokens', { method: 'POST', body: JSON.stringify({ name }) })
    if (body?.token) setIssued(String(body.token))
    if (body) element.reset()
  }

  return (
    <>
      <p className="text-on-surface-variant">
        Works with Microsoft Entra ID, Okta, Google Workspace and others, using OpenID Connect. With SCIM 2.0 your provider can also add and remove people for you.
        Your IT team will know the values below.
      </p>

      {connection && (
        <p className="text-on-surface-variant">
          Connected as <span className="font-mono">{connection.handle}</span> to {connection.issuer}.
          {connection.ssoOnly && ' Members cannot use a password.'}
          {!linked && handleForLink && (
            <>{' '}<a className="underline" href={`/api/auth/sso/start?handle=${encodeURIComponent(handleForLink)}&purpose=link`}>Link my own account</a></>
          )}
          {linked && ' Your account is linked.'}
        </p>
      )}

      {owner && (
        <form onSubmit={save} className="grid grid-cols-1 gap-md md:grid-cols-2">
          <Input label="Short name your team types to sign in" name="handle" defaultValue={connection?.handle ?? ''} required pattern="[a-z0-9][a-z0-9-]{1,38}" placeholder="acme" />
          <Input label="Provider address (issuer URL)" name="issuer" type="url" defaultValue={connection?.issuer ?? ''} required placeholder="https://login.microsoftonline.com/<tenant>/v2.0" />
          <Input label="Client ID" name="clientId" defaultValue={connection?.clientId ?? ''} required />
          <Input label={connection ? 'Client secret (leave blank to keep)' : 'Client secret'} name="clientSecret" type="password" autoComplete="off" required={!connection} />
          <Input label="Scopes" name="scopes" defaultValue={connection?.scopes ?? 'openid profile email'} />
          <Input label="User ID field (sub, or oid for Entra)" name="subjectClaim" defaultValue={connection?.subjectClaim ?? 'sub'} />
          <Input label="Groups field" name="groupsClaim" defaultValue={connection?.groupsClaim ?? 'groups'} />
          <label className="flex flex-col gap-xs">
            <span className="text-label-md font-semibold text-on-surface">Role for new people</span>
            <select name="defaultRole" defaultValue={connection?.defaultRole ?? 'VIEWER'} className="rounded-lg border border-outline bg-surface-container-low px-4 py-3 font-mono text-body-md md:text-label-md text-on-surface">
              {ROLES.map((r) => <option key={r} value={r}>{r.charAt(0) + r.slice(1).toLowerCase()}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-xs md:col-span-2">
            <span className="text-label-md font-semibold text-on-surface">Roles by group, one per line: group=ROLE</span>
            <textarea name="mappings" rows={3} defaultValue={(connection?.mappings ?? []).map((m) => `${m.group}=${m.role}`).join('\n')} className="rounded-lg border border-outline bg-surface-container-low px-4 py-3 font-mono text-label-md text-on-surface" placeholder={'treasury-approvers=APPROVER\ntreasury-admins=OWNER'} />
          </label>
          <label className="flex items-center gap-sm font-mono text-label-md text-on-surface md:col-span-2">
            <input type="checkbox" name="ssoOnly" defaultChecked={connection?.ssoOnly ?? false} className="h-5 w-5" />
            Company sign-in only: this team can no longer use passwords
          </label>
          <div className="md:col-span-2">
            <Button type="submit" variant="secondary" disabled={busy}>{connection ? 'Save connection' : 'Connect'}</Button>
          </div>
        </form>
      )}

      {error && <p role="alert" className="text-error">{error}</p>}

      <dl className="detail-list text-label-md">
        <dt className="text-on-surface-variant">Redirect URI</dt><dd className="break-all font-mono">{redirectUri}</dd>
        <dt className="text-on-surface-variant">SCIM base URL</dt><dd className="break-all font-mono">{scimBase}</dd>
      </dl>

      {owner && connection && (
        <div className="flex flex-col gap-md rounded-xl border border-outline-variant p-md">
          <h3 className="font-semibold text-on-surface">SCIM tokens</h3>
          {issued && (
            <WarningPanel heading="Copy the SCIM token now" consequence="It is shown once; we cannot show it again.">
              <p className="font-mono text-label-md break-all">{issued}</p>
            </WarningPanel>
          )}
          <form onSubmit={issueToken} className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-end gap-sm">
            <Input label="Token name" name="name" maxLength={60} required placeholder="Okta provisioning" className="min-w-0 sm:min-w-[14rem]" />
            <Button type="submit" variant="secondary" disabled={busy}>Make a token</Button>
          </form>
          {scimTokens.length > 0 && (
            <Table>
              <TableHead columns={['Name', 'Starts with', 'Last used', 'Status', '']} />
              <tbody>
                {scimTokens.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>{t.name}</TableCell>
                    <TableCell className="font-mono text-label-sm">{t.prefix}…</TableCell>
                    <TableCell className="text-on-surface-variant">{t.lastUsedAt ? <LocalTime iso={t.lastUsedAt} /> : 'Never'}</TableCell>
                    <TableCell>{t.revokedAt ? 'Turned off' : 'Active'}</TableCell>
                    <TableCell>{!t.revokedAt && <Button type="button" variant="secondary" disabled={busy} onClick={() => void call(`/api/org/sso/scim-tokens/${t.id}`, { method: 'DELETE' })}>Turn off</Button>}</TableCell>
                  </TableRow>
                ))}
              </tbody>
            </Table>
          )}
        </div>
      )}
    </>
  )
}
