import { PageHeading } from '@/components/ui/page-heading'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { pageScope } from '@/lib/api/session-guard'
import { LINK_PREVIEW, loadCampaignDetail } from '@/lib/api/campaign-detail'
import { StatusChip, StellarAddress, Table, TableCell, TableHead, TableRow, type Status } from '@/components/ui'
import { ReclaimPanel } from './reclaim-panel'
import { RegenerateCsv } from './regenerate-csv'
import { env } from '@/lib/config/env'
import { SuspendPanel } from './suspend-panel'
import { SaveTemplate } from './save-template'
import { OutstandingPanel } from './outstanding-panel'
import { SuspendLinkButton } from './links/suspend-link-button'
import { ApprovalPanel } from './approval-panel'
import { approvalStatus, selfApproving } from '@/lib/api/approvals'
import { roleAtLeast } from '@/lib/api/session-guard'
import { FundingTransactions } from './funding-transactions'

export const dynamic = 'force-dynamic'

const CHIP: Record<string, Status> = {
  PENDING: 'pending',
  ACTIVE: 'active',
  CLAIMED: 'claimed',
  EXPIRED: 'expired',
  RECLAIMED: 'reclaimed',
  FAILED: 'failed',
}

/**
 * `/campaigns/[id]` — one campaign, and the actions still open on it.
 *
 * The counts here are the DATABASE's view. Reclaim does not trust them: what
 * can actually be returned is decided by a live ledger query when the sender
 * asks (SPEC.md §3.4), so the number shown below and the number reclaimed can
 * legitimately differ if a recipient claimed in between. The panel says so.
 *
 * The link table is a PREVIEW — the first `LINK_PREVIEW` rows — and the counts
 * are a `groupBy`, so a 10,000-link campaign costs this page ten rows and six
 * integers. The full, filterable table is `/campaigns/[id]/links`.
 */
export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, org } = await pageScope()
  const { id } = await params

  const [loaded, approval] = await Promise.all([loadCampaignDetail(id, org.id), approvalStatus(id, org.id)])
  if (!loaded || !approval) notFound()
  const { campaign, counts, outstanding, outstandingAmount, suspendedLinks, inFlight, expired } = loaded
  const canSuspend = roleAtLeast(org.role, 'OPERATOR')

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-md">
        <div>
          <PageHeading icon="campaign" tone="yellow">{campaign.name}</PageHeading>
          <p className="mt-sm break-all font-mono text-label-md text-on-surface-variant">Campaign ID: <span data-testid="campaign-public-id">{campaign.id}</span></p>
          <p className="mt-sm font-mono text-label-md text-on-surface-variant">
            {campaign.linkCount} links ·{' '}
            {campaign.variableAmounts
              ? `${campaign.assetCode}, amounts vary by link`
              : `${campaign.amountPerLink.toString()} ${campaign.assetCode} each`}{' '}
            ·{' '}
            {expired ? 'expired' : 'expires'} {campaign.expiresAt.toISOString().slice(0, 10)}
          </p>
        </div>
        <div className="flex items-center gap-sm">
          <StatusChip status={CHIP[campaign.status] ?? 'pending'} />
          {campaign.suspendedAt && (
            // Beside the chip, not instead of it: the chip's state is the
            // ledger's truth and suspension changes nothing there (#72).
            <span className="font-mono text-label-sm text-on-surface-variant">suspended · still claimable</span>
          )}
        </div>
      </div>

      <FundingTransactions key={campaign.id} campaignId={campaign.id} network={campaign.network} />

      {campaign.allowExchangeDeposit && (
        // Exchange deposit (#75): recipients may claim to an address plus a memo; the memo is recorded beside the claimant.
        <p className="mt-sm font-mono text-label-md text-on-surface-variant">
          Recipients may claim to an exchange account — a deposit address plus a memo, checked before signing.
        </p>
      )}

      {campaign.renewalOfId && (
        <p className="mt-md text-body-md text-on-surface-variant">
          Renewal round of <Link className="text-primary underline" href={`/campaigns/${campaign.renewalOfId}`}>the original campaign</Link>. Budget: {campaign.renewalBudget?.toFixed()} {campaign.assetCode} returned by reclaim; claimed links are excluded.
        </p>
      )}
      {campaign.renewal && (
        <p className="mt-md text-body-md text-on-surface-variant">
          This round has <Link className="text-primary underline" href={`/campaigns/${campaign.renewal.id}`}>a linked renewal ({campaign.renewal.status.toLowerCase()})</Link>.
          {campaign.renewal.status === 'DRAFT' && <> <Link className="text-primary underline" href={`/campaigns/new?renew=${campaign.id}`}>Continue renewal with its saved recovery phrase</Link>.</>}
        </p>
      )}

      {campaign.emailReceipts && (
        // Signed receipts (#81): each email-delivered recipient is mailed theirs on claim.
        <p className="mt-sm font-mono text-label-md text-on-surface-variant">
          Recipients delivered to by email are sent a signed receipt when they claim.
        </p>
      )}

      {campaign.receiveAsAssets.length > 0 && (
        // Receive-as (#74): what a recipient may convert into at claim time, at a live price with a floor.
        <p className="mt-sm font-mono text-label-md text-on-surface-variant">
          Recipients may receive as{' '}
          {campaign.receiveAsAssets
            .map((ref) => {
              const [code, issuer] = ref.split(':')
              const collides = campaign.receiveAsAssets.filter((other) => other.split(':')[0] === code).length > 1
              return collides && issuer ? `${code} (${issuer.slice(0, 4)}…${issuer.slice(-4)})` : code
            })
            .join(', ')}{' '}
          — converted
          inside the claim at a live price, or {campaign.assetCode} as sent when no market exists.
        </p>
      )}

      <dl className="mt-lg grid grid-cols-2 gap-md md:grid-cols-4">
        {[
          ['Claimed', counts.CLAIMED],
          ['Unclaimed', outstanding],
          ['Reclaimed', counts.RECLAIMED],
          ['Not yet live', counts.PENDING + counts.FAILED],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-outline-variant/50 bg-surface-container p-md">
            <dt className="text-label-md text-on-surface-variant">{label}</dt>
            <dd className="mt-1 font-mono text-headline-md text-on-surface">{value}</dd>
          </div>
        ))}
      </dl>

      {campaign.screeningDecision && campaign.screeningDecision !== 'ALLOW' && (
        <div role="status" className="mt-lg rounded-xl border border-error/40 bg-error-container/30 p-md">
          <p className="text-body-md font-bold text-on-surface">
            {campaign.screeningDecision === 'BLOCK' ? 'Screening block' : 'Screening hold'}
          </p>
          <p className="mt-xs text-body-md text-on-surface-variant">
            {campaign.screeningReason ?? (campaign.screeningDecision === 'BLOCK'
              ? 'Your organisation’s screening callback blocked this campaign. It cannot be signed.'
              : 'Your organisation’s screening callback has not allowed this campaign yet. Signing will ask it again.')}
            {campaign.screenedAt && <> · {campaign.screenedAt.toISOString().replace('T', ' ').slice(0, 16)} UTC</>}
          </p>
        </div>
      )}

      <ApprovalPanel
        campaignId={campaign.id}
        status={{
          required: approval.required,
          needed: approval.needed,
          granted: approval.granted,
          satisfied: approval.satisfied,
          reason: approval.reason,
          approvers: approval.approvers.map((a) => ({ ...a, at: a.at.toISOString() })),
        }}
        canDecide={roleAtLeast(org.role, 'APPROVER')}
        isCreator={selfApproving(campaign, user.id)}
      />

      {['ACTIVE', 'PARTIAL', 'EXPIRED', 'RECLAIMED'].includes(campaign.status) && (
        <OutstandingPanel campaignId={campaign.id} canEdit={canSuspend} renewalExists={campaign.renewal !== null} />
      )}

      {canSuspend && campaign.status !== 'DRAFT' && (
        // Templates (#82): the terms and the recipient list, saved to run again.
        <div className="mt-lg">
          {campaign.claimPolicy !== 'EMAIL' && <SaveTemplate campaignId={campaign.id} />}
        </div>
      )}

      <SuspendPanel
        campaignId={campaign.id}
        assetCode={campaign.assetCode}
        expiresAt={campaign.expiresAt.toISOString()}
        expired={expired}
        suspendedAt={campaign.suspendedAt?.toISOString() ?? null}
        reclaimDueAt={campaign.reclaimDueAt?.toISOString() ?? null}
        outstanding={outstanding}
        outstandingAmount={outstandingAmount}
        suspendedLinks={suspendedLinks}
        inFlight={inFlight}
        canAct={canSuspend && ['ACTIVE', 'PARTIAL', 'CREATING'].includes(campaign.status)}
      />
      {campaign.derivationIndex !== null && roleAtLeast(org.role, 'OPERATOR') && (
        <RegenerateCsv
          campaignId={campaign.id}
          campaignName={campaign.name}
          linkCount={campaign.linkCount}
          derivationIndex={campaign.derivationIndex}
          keyFingerprint={campaign.keyFingerprint}
          withCodes={campaign.claimPolicy === 'CODE'}
          appUrl={env.APP_URL}
          amountPerLink={campaign.amountPerLink.toString()}
          assetCode={campaign.assetCode}
        />
      )}

      <ReclaimPanel
        sponsored={campaign.fundingMode === 'SPONSORED'}
        campaignId={campaign.id}
        network={campaign.network === 'public' ? 'public' : 'testnet'}
        senderPublicKey={campaign.senderPublicKey}
        assetCode={campaign.assetCode}
        expiresAt={campaign.expiresAt.toISOString()}
        expired={expired}
        outstanding={outstanding}
        alreadyReclaimed={campaign.reclaims.map((reclaim) => ({
          transactionHash: reclaim.transactionHash,
          amount: reclaim.amount.toString(),
          balanceCount: reclaim.balanceCount,
        }))}
      />

      <div className="mt-xl flex flex-wrap items-baseline justify-between gap-md">
        <h2 className="text-headline-md text-on-surface">Links</h2>
        <div className="flex flex-wrap gap-md">
          {counts.CLAIMED > 0 && (
            // Signed receipts (#81): one per settled claim, signed as a bundle and each on its own.
            <a
              href={`/api/campaigns/${campaign.id}/receipts?format=csv`}
              className="font-mono text-label-md text-primary underline-offset-4 hover:underline"
              data-testid="download-receipts"
            >
              Download receipts ({counts.CLAIMED})
            </a>
          )}
          <Link
            href={`/campaigns/${campaign.id}/links`}
            className="font-mono text-label-md text-primary underline-offset-4 hover:underline"
          >
            {campaign.linkCount > LINK_PREVIEW
              ? `Showing the first ${Math.min(LINK_PREVIEW, campaign.links.length)} — see all ${campaign.linkCount}`
              : 'Open the full table'}
          </Link>
        </div>
      </div>
      <Table className="mt-md">
        <TableHead columns={['Label', 'Amount', 'Status', 'Claimant', 'Transaction', '']} />
        <tbody>
          {campaign.links.map((link) => (
            <TableRow key={link.id}>
              <TableCell>{link.label ?? '—'}{link.recipientPublicKey && <span className="mt-xs block">Assigned: <StellarAddress value={link.recipientPublicKey} /></span>}</TableCell>
              <TableCell className="font-mono">{link.amount.toFixed()} {campaign.assetCode}</TableCell>
              <TableCell>
                <StatusChip status={CHIP[link.status] ?? 'pending'} />
                {link.suspendedAt && (
                  <span className="ml-sm font-mono text-label-sm text-on-surface-variant">suspended</span>
                )}
              </TableCell>
              <TableCell>{link.claimedBy ? <StellarAddress value={link.claimedBy} /> : '—'}</TableCell>
              <TableCell>{link.claimTxHash ? <StellarAddress value={link.claimTxHash} /> : '—'}</TableCell>
              <TableCell>
                {canSuspend && link.status === 'ACTIVE' && !link.suspendedAt && !campaign.suspendedAt && !expired && (
                  <SuspendLinkButton campaignId={campaign.id} linkId={link.id} expiresAt={campaign.expiresAt.toISOString()} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </>
  )
}
