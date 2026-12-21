import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ClaimedBar, StateBadge, StellarAddress } from '@/components/ui'
import { approvalStatus, selfApproving } from '@/lib/api/approvals'
import { LINK_PREVIEW, loadCampaignDetail } from '@/lib/api/campaign-detail'
import { pageScope, roleAtLeast } from '@/lib/api/session-guard'
import { claimRule, linkState, prizeSummary } from '@/lib/campaign/plain-words'
import { env } from '@/lib/config/env'
import { ApprovalPanel } from './approval-panel'
import { Deadline } from './deadline'
import { FinishPayment } from './finish-payment'
import { FundingTransactions } from './funding-transactions'
import { CopyLink, DownloadLinks, LinksAccess, MoreButton } from './links-access'
import { OutstandingPanel } from './outstanding-panel'
import { ReclaimPanel } from './reclaim-panel'
import { SaveTemplate } from './save-template'
import { SuspendPanel } from './suspend-panel'

export const dynamic = 'force-dynamic'

const TEXT_LINK = 'text-primary underline underline-offset-4'
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-sm px-lg'
// The header and each row are separate grids, so the last column needs a fixed width to line up.
const COLUMNS = { link: 'lg:grid-cols-[minmax(0,1fr)_170px_140px_130px_120px]', code: 'lg:grid-cols-[minmax(0,1fr)_170px_140px_130px_220px]' }

/**
 * `/campaigns/[id]` — one campaign: who claimed, who has not, and what to do next.
 *
 * The counts here are the DATABASE's view. Reclaim does not trust them: what
 * can actually be returned is decided by a live ledger query when the sender
 * asks (SPEC.md §3.4), so the amount shown and the amount returned can
 * differ if a recipient claimed in between. The panel says so.
 *
 * The list is a PREVIEW — the first `LINK_PREVIEW` rows — and the counts are a
 * `groupBy`, so a 10,000-link campaign costs this page ten rows and six
 * integers. The full, filterable table is `/campaigns/[id]/links`.
 */
export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, org } = await pageScope()
  const { id } = await params

  const [loaded, approval] = await Promise.all([loadCampaignDetail(id, org.id), approvalStatus(id, org.id)])
  if (!loaded || !approval) notFound()
  const { campaign, counts, outstanding, outstandingAmount, unpaidAmount, suspendedLinks, inFlight, expired } = loaded
  const operator = roleAtLeast(org.role, 'OPERATOR')
  const expiresAt = campaign.expiresAt.toISOString()
  const unpaid = counts.PENDING + counts.FAILED
  const registered = Object.values(counts).reduce((sum, n) => sum + n, 0)
  const unpaidOpen = operator && !expired && !campaign.suspendedAt && ['DRAFT', 'CREATING', 'PARTIAL'].includes(campaign.status)
  // Links are made in the browser, so a campaign without its links can only go on where they are made.
  const setupHref = campaign.renewalOfId ? `/campaigns/new?renew=${campaign.renewalOfId}`
    : campaign.templateRun?.status === 'PREPARED' ? `/campaigns/new?draft=${campaign.id}` : '/campaigns/new'
  const live = ['ACTIVE', 'PARTIAL', 'CREATING'].includes(campaign.status)
  const canTurnOff = operator && live && !campaign.suspendedAt && !expired && outstanding > 0
  const canSaveTemplate = operator && campaign.status !== 'DRAFT' && campaign.claimPolicy !== 'EMAIL'
  const canUnlock = operator && campaign.derivationIndex !== null
  const row = `${ROW} ${campaign.claimPolicy === 'CODE' ? COLUMNS.code : COLUMNS.link}`
  const hasMore = canTurnOff || canSaveTemplate || canUnlock || counts.CLAIMED > 0

  const approvalPanel = (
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
  )
  const suspendPanel = (
    <SuspendPanel
      campaignId={campaign.id}
      assetCode={campaign.assetCode}
      expiresAt={expiresAt}
      expired={expired}
      suspendedAt={campaign.suspendedAt?.toISOString() ?? null}
      outstanding={outstanding}
      outstandingAmount={outstandingAmount}
      suspendedLinks={suspendedLinks}
      inFlight={inFlight}
      canAct={operator && live}
    />
  )

  return (
    <div className="campaign-detail flex flex-col gap-[20px]">
      <Link href="/dashboard" className="inline-flex min-h-11 items-center self-start text-label-md text-primary hover:underline">Back to campaigns</Link>

      <LinksAccess
        campaign={canUnlock ? {
          id: campaign.id,
          name: campaign.name,
          linkCount: campaign.linkCount,
          derivationIndex: campaign.derivationIndex!,
          keyFingerprint: campaign.keyFingerprint,
          withCodes: campaign.claimPolicy === 'CODE',
          amountPerLink: campaign.amountPerLink.toFixed(),
          assetCode: campaign.assetCode,
          appUrl: env.APP_URL,
          needsExport: campaign.csvExportedAt === null,
        } : null}
        header={
          <div className="flex flex-wrap items-start justify-between gap-md">
            <div className="min-w-0">
              <h1 className="break-words text-headline-lg font-bold text-primary">{campaign.name}</h1>
              <p className="mt-xs text-on-surface-variant">
                {prizeSummary({ ...campaign, amountPerLink: campaign.amountPerLink.toFixed() })}. {claimRule(campaign.claimPolicy)}
              </p>
            </div>
            <div className="flex flex-wrap gap-sm">
              <DownloadLinks />
              {hasMore && <MoreButton />}
            </div>
          </div>
        }
        more={hasMore && (
          <div className="flex flex-col gap-lg">
            <div className="flex flex-wrap items-center gap-sm">
              {canSaveTemplate && <SaveTemplate campaignId={campaign.id} />}
              <DownloadLinks format="csv" />
              {counts.CLAIMED > 0 && (
                // Signed receipts (#81): one per settled claim, signed as a bundle and each on its own.
                <a href={`/api/campaigns/${campaign.id}/receipts?format=csv`} className="inline-flex min-h-11 items-center rounded-[10px] border border-outline-variant px-4 py-3 text-label-md font-semibold text-on-surface" data-testid="download-receipts">
                  Download receipts ({counts.CLAIMED})
                </a>
              )}
            </div>
            {canTurnOff && suspendPanel}
            {canTurnOff && <p className="text-label-md text-on-surface-variant">Sent one link to the wrong person? <Link href={`/campaigns/${campaign.id}/links?status=ACTIVE`} className={TEXT_LINK}>Turn off just that link</Link>.</p>}
          </div>
        )}
      >
        {campaign.screeningDecision && campaign.screeningDecision !== 'ALLOW' && (
          <div role="status" className="rounded-xl border border-error/40 bg-error-container/30 p-md">
            <p className="font-bold text-on-surface">{campaign.screeningDecision === 'BLOCK' ? 'This campaign was blocked' : 'This campaign is on hold'}</p>
            <p className="mt-xs text-on-surface-variant">
              {campaign.screeningReason ?? (campaign.screeningDecision === 'BLOCK'
                ? 'Your organisation’s screening check blocked it, so it cannot be paid.'
                : 'Your organisation’s screening check has not allowed it yet. Paying will ask it again.')}
            </p>
          </div>
        )}

        {!approval.satisfied && approvalPanel}

        {unpaidOpen && registered < campaign.linkCount && (
          <section aria-label="Set up not finished" className="flex flex-wrap items-center justify-between gap-md rounded-xl bg-[#fcf1e2] px-lg py-md">
            <p className="text-on-surface"><strong>This campaign was not finished.</strong> Its links were never made and no money moved.</p>
            <Link href={setupHref} className="product-create-link">{setupHref === '/campaigns/new' ? 'Start again' : 'Finish it'}</Link>
          </section>
        )}
        {unpaid > 0 && registered === campaign.linkCount && (
          unpaidOpen && approval.satisfied ? (
            <FinishPayment
              campaignId={campaign.id}
              network={campaign.network === 'public' ? 'public' : 'testnet'}
              senderPublicKey={campaign.senderPublicKey}
              unpaid={unpaid}
              linkCount={campaign.linkCount}
              amount={`${unpaidAmount} ${campaign.assetCode}`}
              saved={campaign.csvExportedAt !== null}
              canUnlock={canUnlock}
            />
          ) : (
            <p role="status" className="rounded-xl bg-[#fcf1e2] px-lg py-md text-on-surface">
              <strong>{unpaid} of {campaign.linkCount} {campaign.linkCount === 1 ? 'link has' : 'links have'} no money in {unpaid === 1 ? 'it' : 'them'}.</strong> Do not send {unpaid === 1 ? 'it' : 'them'}.
            </p>
          )
        )}

        <ReclaimPanel
          sponsored={campaign.fundingMode === 'SPONSORED'}
          campaignId={campaign.id}
          network={campaign.network === 'public' ? 'public' : 'testnet'}
          senderPublicKey={campaign.senderPublicKey}
          assetCode={campaign.assetCode}
          expiresAt={expiresAt}
          expired={expired}
          outstanding={outstanding}
          outstandingAmount={outstandingAmount}
          canRenew={operator && expired && !campaign.renewal}
          alreadyReclaimed={campaign.reclaims.map((reclaim) => ({
            transactionHash: reclaim.transactionHash,
            amount: reclaim.amount.toFixed(),
            balanceCount: reclaim.balanceCount,
          }))}
        />

        {campaign.suspendedAt && suspendPanel}

        {campaign.renewal && (
          <p className="text-on-surface-variant">
            The returned money was used for <Link className={TEXT_LINK} href={`/campaigns/${campaign.renewal.id}`}>a new round</Link>.
            {campaign.renewal.status === 'DRAFT' && <> It is not paid yet. <Link className={TEXT_LINK} href={`/campaigns/new?renew=${campaign.id}`}>Finish it</Link>.</>}
          </p>
        )}
        {campaign.renewalOfId && (
          <p className="text-on-surface-variant">
            A new round of <Link className={TEXT_LINK} href={`/campaigns/${campaign.renewalOfId}`}>an earlier campaign</Link>, paid with the {campaign.renewalBudget?.toFixed()} {campaign.assetCode} that came back.
          </p>
        )}

        <div className="grid gap-md md:grid-cols-3">
          <div className="solid-card px-[20px] py-md md:col-span-2">
            <p className="mb-md flex flex-wrap justify-between gap-x-md">
              <strong data-testid="claimed-count">{counts.CLAIMED} of {campaign.linkCount} claimed</strong>
              {outstanding > 0 && <span className="text-on-surface-variant">{outstandingAmount} {campaign.assetCode} {expired ? 'not claimed' : 'still waiting'}</span>}
            </p>
            <ClaimedBar claimed={counts.CLAIMED} total={campaign.linkCount} />
          </div>
          <div className="solid-card px-[20px] py-md"><Deadline expiresAt={expiresAt} expired={expired} /></div>
        </div>

        {campaign.links.length > 0 && (
          <section aria-label="People" className="solid-card overflow-hidden">
            <div aria-hidden="true" className={`${row} max-lg:hidden border-b border-outline-variant py-[12px] text-label-md text-on-surface-variant`}>
              <span>Person</span><span>Amount</span><span>Status</span><span>Claimed by</span><span />
            </div>
            <ul data-testid="people">
              {campaign.links.map((link, index) => {
                const name = link.label || `Person ${index + 1}`
                const canCopy = link.status === 'ACTIVE' && !link.suspendedAt && !campaign.suspendedAt && !expired
                return (
                  <li key={link.id} className={`${row} border-b border-outline-variant py-md last:border-b-0`}>
                    <span className="min-w-0 break-words font-semibold text-on-surface">
                      {name}
                      {link.recipientPublicKey && <span className="block text-label-md font-normal text-on-surface-variant">Only for <StellarAddress value={link.recipientPublicKey} /></span>}
                    </span>
                    <span className="break-all text-right text-on-surface lg:text-left">{link.amount.toFixed()} {campaign.assetCode}</span>
                    <span><StateBadge {...linkState({ status: link.status, suspendedAt: link.suspendedAt ?? campaign.suspendedAt }, expired)} /></span>
                    <span className={link.claimedBy ? 'text-right text-label-md text-on-surface-variant lg:text-left' : 'hidden lg:block'}>
                      {link.claimedBy && <><span className="sr-only">Claimed by </span><StellarAddress value={link.claimedBy} /></>}
                    </span>
                    <span className="col-start-2 justify-self-end text-right lg:col-start-auto">
                      {link.status === 'CLAIMED' && link.claimedBy && (
                        // The signed receipt for this claim (#81): the file IS the signed bytes.
                        <a href={`/api/campaigns/${campaign.id}/links/${link.id}/receipt`} aria-label={`Get receipt for ${name}`} className={`inline-flex min-h-11 items-center text-label-md ${TEXT_LINK}`} data-testid="link-receipt">Get receipt</a>
                      )}
                      {canCopy && <CopyLink publicKey={link.ephemeralPublicKey} name={name} />}
                    </span>
                  </li>
                )
              })}
            </ul>
            {campaign.linkCount > LINK_PREVIEW && (
              <Link href={`/campaigns/${campaign.id}/links`} className="flex min-h-11 items-center border-t border-outline-variant px-lg py-md text-label-md font-semibold text-primary hover:underline">
                See all {campaign.linkCount} people
              </Link>
            )}
          </section>
        )}
      </LinksAccess>

      <details className="solid-card">
        <summary className="min-h-11 cursor-pointer content-center px-lg text-label-md font-semibold text-primary">Technical details</summary>
        <div className="flex flex-col gap-lg border-t border-outline-variant p-lg">
          <dl className="detail-list text-label-md">
            <dt className="text-on-surface-variant">Campaign ID</dt><dd className="break-all font-mono" data-testid="campaign-public-id">{campaign.id}</dd>
            <dt className="text-on-surface-variant">Network</dt><dd>{campaign.network === 'public' ? 'Mainnet' : 'Testnet'}</dd>
            <dt className="text-on-surface-variant">Paid from</dt><dd className="break-all font-mono">{campaign.senderPublicKey}</dd>
            {campaign.allowExchangeDeposit && <><dt className="text-on-surface-variant">Exchange accounts</dt><dd>People can claim to a deposit address plus a memo.</dd></>}
            {campaign.emailReceipts && <><dt className="text-on-surface-variant">Email receipts</dt><dd>People reached by email get a signed receipt when they claim.</dd></>}
            {campaign.receiveAsAssets.length > 0 && <><dt className="text-on-surface-variant">Can receive as</dt><dd className="break-all">{campaign.receiveAsAssets.map(assetLabel).join(', ')}</dd></>}
          </dl>
          {approval.satisfied && approvalPanel}
          <FundingTransactions key={campaign.id} campaignId={campaign.id} network={campaign.network} />
          {['ACTIVE', 'PARTIAL', 'EXPIRED', 'RECLAIMED'].includes(campaign.status) && <OutstandingPanel campaignId={campaign.id} canEdit={operator} />}
          <Link href={`/campaigns/${campaign.id}/links`} className={`self-start text-label-md ${TEXT_LINK}`}>Every link, with references and transactions</Link>
        </div>
      </details>
    </div>
  )
}

/** Code, plus the issuer when two assets share the code. */
function assetLabel(ref: string, _index: number, all: string[]): string {
  const [code = '', issuer] = ref.split(':')
  const collides = all.filter((other) => other.split(':')[0] === code).length > 1
  return collides && issuer ? `${code} (${issuer.slice(0, 4)}…${issuer.slice(-4)})` : code
}
