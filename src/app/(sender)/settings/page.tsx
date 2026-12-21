import { PageTop } from '@/components/list/page-top'
import { pageScope } from '@/lib/api/session-guard'
import Link from 'next/link'
import { listApiKeys } from '@/lib/auth/api-key'
import { ApiKeys } from './api-keys'
import { Webhooks } from './webhooks'
import { SingleSignOn } from './sso'
import { connectionForOrg, publicView } from '@/lib/auth/sso/connections'
import { listScimTokens } from '@/lib/auth/sso/scim'
import { redirectUri } from '@/lib/auth/sso/oidc'
import { scimBase } from '@/lib/auth/sso/scim-http'
import { prisma } from '@/lib/db/client'
import { listEndpoints } from '@/lib/webhooks/manage'
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events'
import { PasswordChange } from './password-change'
import { Reports, Team, TeamRules } from './organisation'
import { SettingsGroup } from './group'
import { listMembers } from '@/lib/api/organizations'
import { supportedCurrencies } from '@/lib/stellar/rates'

export const dynamic = 'force-dynamic'

/**
 * /settings — account and API keys. SPEC.md §6.6.
 *
 * The key list is rendered on the server from `listApiKeys`, which selects
 * prefix and timestamps and never `keyHash`. There is no endpoint and no query
 * anywhere that can return a key after the moment it was issued.
 */
export default async function SettingsPage() {
  const { user, org } = await pageScope()
  const [keys, members, endpoints, sso, scimTokens] = await Promise.all([listApiKeys(org.id), listMembers(org.id), listEndpoints(org.id), connectionForOrg(org.id), listScimTokens(org.id)])
  const linked = sso ? (await prisma.ssoIdentity.count({ where: { userId: user.id, connectionId: sso.id } })) > 0 : false

  const owner = org.role === 'OWNER'
  const memberViews = members.map((m) => ({ userId: m.userId, username: m.username, role: m.role, invited: m.invited, isActive: m.isActive }))
  const liveKeys = keys.filter((key) => !key.revokedAt).length

  return (
    <div className="settings-content flex min-w-0 flex-col gap-lg">
      <PageTop title="Settings">You are signed in as {user.username}.</PageTop>

      <div className="grid grid-cols-1 items-start gap-lg lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-lg">
      <section className="solid-card p-lg">
        <h2 className="text-headline-sm text-on-surface">Password</h2>
        <p className="mt-xs text-on-surface-variant">Changing it signs you out everywhere else.</p>
        <PasswordChange />
      </section>

      <section className="solid-card flex flex-wrap items-center justify-between gap-md p-lg">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h2 className="text-headline-sm text-on-surface">Extra sign-in step</h2>
          <p className="mt-xs text-on-surface-variant">
            A passkey or a code from an app on your phone. Kleym asks for it when you sign in, pay, get money back or make an API key.
          </p>
        </div>
        <Link href="/settings/security" className="inline-flex min-h-11 items-center rounded-[10px] border border-outline-variant bg-surface px-4 py-3 text-label-md font-semibold text-primary">Set it up</Link>
      </section>

      <Team name={org.name} role={org.role} selfId={user.id} members={memberViews} />
      </div>

      <div className="flex min-w-0 flex-col gap-lg">
      <section aria-labelledby="rules-heading" className="flex flex-col gap-md">
        <h2 id="rules-heading" className="text-headline-sm text-on-surface">Team rules</h2>
        <TeamRules owner={owner} policy={{ approvalThreshold: org.approvalThreshold, approvalsRequired: org.approvalsRequired }} mfaPolicy={org.mfaPolicy} />
      </section>

      <section aria-labelledby="reports-heading" className="flex flex-col gap-md">
        <h2 id="reports-heading" className="text-headline-sm text-on-surface">Reports and checks</h2>
        <Reports owner={owner} screeningUrl={org.screeningUrl} reportingCurrency={org.reportingCurrency} currencies={supportedCurrencies()} />
      </section>

      <section aria-labelledby="developer-heading" className="flex flex-col gap-md">
        <div>
          <h2 id="developer-heading" className="text-headline-sm text-on-surface">For developers and IT</h2>
          <p className="mt-xs text-on-surface-variant">You do not need these to send prizes.</p>
        </div>
        <SettingsGroup title="API keys" hint="Let your own software use this team’s campaigns." state={liveKeys === 0 ? 'None' : `${liveKeys} active`}>
          <ApiKeys initialKeys={keys.map(serialise)} />
        </SettingsGroup>
        <SettingsGroup title="Company sign-in (SSO)" hint="Let your team sign in with your company account." state={sso ? 'Connected' : 'Off'}>
          <SingleSignOn
            connection={publicView(sso)}
            redirectUri={redirectUri()}
            scimBase={scimBase()}
            scimTokens={scimTokens.map((t) => ({ id: t.id, name: t.name, prefix: t.prefix, lastUsedAt: t.lastUsedAt?.toISOString() ?? null, revokedAt: t.revokedAt?.toISOString() ?? null }))}
            owner={owner}
            linked={linked}
            handleForLink={sso?.handle ?? null}
          />
        </SettingsGroup>
        <SettingsGroup title="Webhooks" hint="Tell another system when something happens in Kleym." state={endpoints.length === 0 ? 'None' : endpoints.some((e) => e.disabledAt) ? 'Needs attention' : `${endpoints.length} active`}>
          <Webhooks
            owner={owner}
            events={WEBHOOK_EVENTS}
            endpoints={endpoints.map((e) => ({ id: e.id, url: e.url, events: e.events, disabledAt: e.disabledAt?.toISOString() ?? null, failures: e.failures, parked: e._count.deliveries, createdAt: e.createdAt.toISOString() }))}
          />
        </SettingsGroup>
      </section>
      </div>
      </div>
    </div>
  )
}

function serialise(key: Awaited<ReturnType<typeof listApiKeys>>[number]) {
  return {
    id: key.id,
    name: key.name,
    scope: key.scope,
    prefix: key.prefix,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
  }
}
