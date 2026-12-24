'use client'

/**
 * The four-step "Send prizes" wizard: what, who, check and pay, links. SPEC.md §5.3.
 *
 * Everything here runs in the browser, because everything here touches keys.
 * The only thing that crosses to the server is `publicHalves` — the G…
 * addresses — plus the campaign's own metadata (AGENT.md §1).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { StrKey } from '@stellar/stellar-sdk'
import { Button } from '@/components/ui'
import { deriveEphemeralKeys, generateEphemeralKeys, publicHalves, type Attestation, type EphemeralKey } from '@/lib/campaign/keygen'
import { phraseFingerprint, randomCampaignIndex } from '@/lib/campaign/derive'
import { parseEmailRecipients, emailRecipientSnapshot, type EmailRecipients as ImportedEmails } from '@/lib/campaign/email-recipients'
import { parseWalletRecipients, walletRecipientSnapshot, type WalletRecipients as ImportedRecipients } from '@/lib/campaign/wallet-recipients'
import { parseLabels, buildRecipientListCsv, hasPrizeAmountColumn } from '@/lib/campaign/csv'
import { isStellarAmount } from '@/lib/stellar/amount'
import { carryAmounts, updatePrizeAmount } from '@/lib/campaign/prize-amounts'
import { parseAssigned } from '@/lib/campaign/assigned'
import { parseReceiveAs, receiveAsErrorMessage, type ReceiveAsEntry } from '@/lib/campaign/receive-as'
import { affordability, computeCost, type CostBreakdown } from '@/lib/campaign/cost'
import { parseTrancheSchedule, splitIntoTranches, vestingPlanProblem, type TrancheInput, type VestingStep } from '@/lib/campaign/tranches'
import { VestingSchedule } from './vesting-schedule'
import { triggerDownload } from './download-gate'
import { canContinuePastExport, useWizard, type WizardConfig } from './use-wizard'
import { StepProgress, WhatStep, WhoStep, type ClaimPolicy, type PeopleMode } from './steps'
import { CheckStep } from './check-step'
import { LinksStep } from './links-step'
import { useStepUp } from '@/components/mfa/use-step-up'
import { connectWallet, signEnvelope, walletErrorMessage, watchWallet } from '@/lib/wallet/signing'
import { localExpiry, expiryError, presetExpiry, type ExpiryChoice } from '@/lib/campaign/expiry'
import { submitFundingBatch } from '@/lib/campaign/funding-submit'
import { PrepareRefused, prepareBatch, problemDetail, waitForBatchConfirmation } from '@/lib/campaign/funding-batches'
import { report } from '@/lib/analytics/browser'
import { clearForm, readForm, saveForm } from '@/lib/campaign/saved-form'
import { holdWalletHandoff } from '@/lib/wallet/handoff'

const STEPS = ['What are you sending?', 'Who can claim?', 'Check and pay', 'Your prize links']
const PROGRESS = ['what you send', 'who can claim', 'check and pay', 'your links']

interface Balance {
  assetCode: string
  assetIssuer: string | null
  balance: string
}

/** Stable identity, so a memo keyed on it does not invalidate every render. */
const EMPTY_BALANCES: Balance[] = []
const subscribeHydration = () => () => {}
const hydratedClient = () => true
const hydratedServer = () => false

interface Draft {
  name: string
  network: 'testnet' | 'public'
  senderPublicKey: string
  assetCode: string
  assetIssuer: string
  amountPerLink: string
  linkCount: number
  expiresAt: string
}

/** What is kept of an unfinished form. The wallet is connected again, never restored. */
interface SavedForm {
  step: number
  draft: Omit<Draft, 'senderPublicKey'>
  mode: PeopleMode
  recipientsCsv: string
  labelError: string | null
  labels: string[]
  attestations: (Attestation | null)[]
  amounts: (string | null)[]
  assignedText: string
  claimPolicy: ClaimPolicy
  expiryChoice: ExpiryChoice
  vesting: VestingStep[] | null
  receiveAsRaw: string
  allowExchangeDeposit: boolean
  emailReceipts: boolean
  reminderDays: number[]
}

/** Brings back an unfinished form. The server cannot see it, so the form remounts with it after hydration. */
export function CampaignWizard(config: WizardConfig) {
  const hydrated = useSyncExternalStore(subscribeHydration, hydratedClient, hydratedServer)
  const [round, setRound] = useState(0)
  const key = config.savedFormKey ?? null
  const saved = useMemo(() => {
    const form = hydrated && key && round === 0 ? readForm<SavedForm>(key) : null
    if (!form) return null
    // "1 week" means a week from now, not from when the form was last open.
    const expiresAt = form.expiryChoice === 'custom' ? form.draft.expiresAt : presetExpiry(form.expiryChoice)
    // Dates that may have passed are checked again on the step that sets them.
    return { ...form, step: Math.min(form.step, expiryError(expiresAt) || form.vesting ? 1 : 2), draft: { ...form.draft, expiresAt } }
  }, [hydrated, key, round])
  return (
    <WizardForm key={saved ? 'saved' : round} config={config} hydrated={hydrated} saved={saved}
      onStartOver={() => { if (key) clearForm(key); setRound((r) => r + 1) }} />
  )
}

function WizardForm({ config, hydrated, saved, onStartOver }: { config: WizardConfig; hydrated: boolean; saved: SavedForm | null; onStartOver: () => void }) {
  const router = useRouter()
  const wizard = useWizard(saved?.step)
  const [clearing, setClearing] = useState(false)
  const stepPanel = useRef<HTMLFieldSetElement>(null)
  const previousStep = useRef(wizard.step)
  useEffect(() => {
    // Step changes are in-place, so the router cannot restore scroll for us.
    // Do not move the page for validation, balance refreshes or wallet handoffs.
    if (previousStep.current === wizard.step) return
    previousStep.current = wizard.step
    stepPanel.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [wizard.step])
  useEffect(() => report({ event: 'send_prizes_step', step: wizard.step + 1 }), [wizard.step])
  const stepUp = useStepUp()
  const registeredCampaign = useRef<string | null>(null)
  const signingInProgress = useRef(false)
  const connectionInProgress = useRef(false)
  const [walletConnecting, setWalletConnecting] = useState(false)
  /** Desktop wallet follow-up (#151): the active account and network after connecting. */
  const [walletState, setWalletState] = useState<{ address: string; networkProblem: string | null } | null>(null)
  const stopWatching = useRef<(() => void) | null>(null)
  useEffect(() => () => stopWatching.current?.(), [])
  const keysExist = useRef(false)
  useEffect(() => { keysExist.current = wizard.keys.length > 0 }, [wizard.keys])

  // A public app-opening link restarts in another document; it cannot move keys.
  useEffect(() => {
    if (wizard.step >= 2 && wizard.phase !== 'complete') return holdWalletHandoff()
  }, [wizard.step, wizard.phase])

  const reissue = config.reissue ?? null
  /** Template (#82): terms and list prefilled; for a prepared run the campaign already exists. */
  const template = config.template ?? null
  /** A prepared run's terms and list cannot change here: they are the draft's, fixed at preparation. */
  const locked = template?.draftCampaignId !== null && template?.draftCampaignId !== undefined
  const [expiryChoice, setExpiryChoice] = useState<ExpiryChoice>(saved?.expiryChoice ?? (template || reissue ? 'custom' : '7d'))
  const [expiryNow, setExpiryNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setExpiryNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const [draft, setDraft] = useState<Draft>(saved ? { ...saved.draft, senderPublicKey: '' } : {
    // A reissue (#78) carries the source campaign's terms; only the expiry is new.
    // A template (#82) carries every term, and its own expiry offset.
    name: template?.name ?? (reissue ? `${reissue.name.slice(0, 110)} (renewal)` : ''),
    network: template?.network ?? reissue?.network ?? config.stellar.network,
    senderPublicKey: template?.senderPublicKey ?? reissue?.senderPublicKey ?? '',
    assetCode: template?.assetCode ?? reissue?.assetCode ?? config.stellar.defaultAsset.assetCode,
    assetIssuer: template ? (template.assetIssuer ?? '') : reissue ? (reissue.assetIssuer ?? '') : config.stellar.defaultAsset.assetIssuer,
    amountPerLink: template?.amountPerLink ?? reissue?.amountPerLink ?? '',
    linkCount: template ? Math.max(1, template.linkCount) : reissue ? Math.max(1, reissue.outstanding) : 0,
    expiresAt: template ? localExpiry(new Date(template.expiresAt)) : reissue?.draftExpiry ? localExpiry(new Date(reissue.draftExpiry)) : reissue ? '' : defaultExpiry(),
  })
  /** Reminder points (#78): days before expiry at which emailed, unclaimed recipients hear again. */
  const [reminderDays, setReminderDays] = useState<number[]>(config.legacyEmailDeliveryAvailable ? saved?.reminderDays ?? template?.reminderDaysBefore ?? reissue?.draftReminders ?? [] : [])

  /*
   * One piece of state keyed by the address it describes, rather than three
   * that have to be cleared together. Clearing them in an effect when the
   * address changes is a second render with stale balances on screen — and
   * "stale balances" here means the affordability check answering about an
   * account the sender is no longer using.
   */
  const [lookup, setLookup] = useState<{
    key: string
    exists: boolean | null
    balances: Balance[]
  }>({ key: '', exists: null, balances: [] })

  const [lookupVersion, setLookupVersion] = useState(0)
  const lookupKey = `${draft.network}:${draft.senderPublicKey}`
  const complete = StrKey.isValidEd25519PublicKey(draft.senderPublicKey)
  const fresh = lookup.key === lookupKey

  // All three derived, not stored: "still checking" is precisely "the address
  // is complete and the answer on hand is about a different one".
  const checking = complete && !fresh
  const accountExists = complete && fresh ? lookup.exists : null
  const balances = useMemo(
    () => (complete && fresh ? lookup.balances : EMPTY_BALANCES),
    [complete, fresh, lookup.balances],
  )
  const [reservePerLink, setReservePerLink] = useState<string | null>(null)
  const [sponsoredReservePerLink, setSponsoredReservePerLink] = useState<string | null>(null)
  const sponsored = draft.assetCode === 'USDC' && !locked
  /* The template's recipient list (#82), parsed once as initial state. */
  const [labelsInitial] = useState(config.template?.recipientsCsv ?? '')
  const initialRecipients = useMemo(() => {
    if (labelsInitial.trim() === '') return null
    if (config.template?.claimPolicy === 'email') {
      try { return { ok: true, ...parseEmailRecipients(labelsInitial, config.maxLinksPerCampaign) } } catch { return null }
    }
    if (config.template?.claimPolicy === 'wallet') {
      try { return { ok: true, ...parseWalletRecipients(labelsInitial, config.maxLinksPerCampaign) } } catch { return null }
    }
    const parsed = parseLabels(labelsInitial, Math.max(1, config.template?.linkCount ?? 0))
    return parsed.ok ? parsed : null
  }, [labelsInitial, config.template?.linkCount, config.template?.claimPolicy, config.maxLinksPerCampaign])
  const [labels, setLabels] = useState<string[]>(() => saved?.labels ?? initialRecipients?.labels ?? [])
  const [attestations, setAttestations] = useState<(Attestation | null)[]>(() => saved?.attestations ?? initialRecipients?.attestations ?? [])
  /** Per-link amounts (#73) from the pasted CSV; empty means every link pays the default. */
  const [amounts, setAmounts] = useState<(string | null)[]>(() => saved?.amounts ?? initialRecipients?.amounts ?? [])
  /** Vesting (D1): a campaign-wide split of every link, or null for single payouts. */
  const [vesting, setVesting] = useState<VestingStep[] | null>(saved?.vesting ?? null)
  const listed = labels.some(Boolean)
  const [mode, setMode] = useState<PeopleMode>(saved?.mode ?? (reissue || (template && !listed) ? 'count' : 'names'))
  /** What the names box shows. An email or wallet template's own columns belong to step 2, not here. */
  const [recipientsCsv, setRecipientsCsv] = useState(() => saved?.recipientsCsv ?? (template?.claimPolicy === 'email' || template?.claimPolicy === 'wallet' ? labels.join('\n') : labelsInitial))
  /** Emails or wallet addresses, one per line, in the order of the people in step 1. */
  const [assignedText, setAssignedText] = useState(() => {
    if (saved) return saved.assignedText
    if (!initialRecipients) return ''
    if ('emails' in initialRecipients) return initialRecipients.emails.join('\n')
    if ('wallets' in initialRecipients) return initialRecipients.wallets.join('\n')
    return ''
  })
  const [labelError, setLabelError] = useState<string | null>(saved?.labelError ?? null)
  const [filename, setFilename] = useState<string | null>(null)
  /** Who may claim (#79). Open unless the sender says otherwise. */
  const [claimPolicy, setClaimPolicy] = useState<ClaimPolicy>(saved?.claimPolicy ?? template?.claimPolicy ?? reissue?.draftPolicy ?? 'open')
  const assigned = useMemo(
    () => (claimPolicy === 'email' || claimPolicy === 'wallet' ? parseAssigned(claimPolicy, assignedText, draft.linkCount, draft.senderPublicKey) : { values: [], error: null }),
    [claimPolicy, assignedText, draft.linkCount, draft.senderPublicKey],
  )
  const emails = useMemo(() => (claimPolicy === 'email' ? assigned.values : []), [claimPolicy, assigned])
  const wallets = useMemo(() => (claimPolicy === 'wallet' ? assigned.values : []), [claimPolicy, assigned])
  /** An unnamed campaign still needs a name on Home and in the filename. */
  const campaignName = draft.name.trim() || `Prizes ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  /**
   * Receive-as (#74). The raw field is state; its parse is DERIVED from the
   * raw text AND the campaign asset, so changing the asset after typing the
   * list re-validates "differs from the campaign asset" here rather than as
   * a 400 at signing.
   */
  const [receiveAsRaw, setReceiveAsRaw] = useState(saved?.receiveAsRaw ?? template?.receiveAsRaw ?? reissue?.draftReceiveAs ?? '')
  const receiveAsParsed = useMemo(
    () => parseReceiveAs(receiveAsRaw, { assetCode: draft.assetCode, assetIssuer: draft.assetIssuer }),
    [receiveAsRaw, draft.assetCode, draft.assetIssuer],
  )
  const receiveAs = useMemo<ReceiveAsEntry[]>(() => (receiveAsParsed.ok ? receiveAsParsed.assets : []), [receiveAsParsed])
  const receiveAsError = receiveAsParsed.ok ? null : receiveAsErrorMessage(receiveAsParsed)
  const onReceiveAs = useCallback((raw: string) => setReceiveAsRaw(raw), [])
  const [allowExchangeDeposit, setAllowExchangeDeposit] = useState(saved?.allowExchangeDeposit ?? template?.allowExchangeDeposit ?? reissue?.draftExchangeDeposit ?? false)
  const [emailReceipts, setEmailReceipts] = useState(saved?.emailReceipts ?? false)

  /*
   * Keep the typed form until a campaign exists. After that a copy would invite
   * paying the same people twice, so it goes, and stays gone while links exist.
   */
  const savedFormKey = config.savedFormKey ?? null
  useEffect(() => {
    if (!hydrated || !savedFormKey) return
    const typed = draft.name || draft.amountPerLink || recipientsCsv.trim() || assignedText.trim()
    if (wizard.campaignId || !typed) return clearForm(savedFormKey)
    const { senderPublicKey: _wallet, ...terms } = draft
    void _wallet
    saveForm(savedFormKey, { step: wizard.step, draft: terms, mode, recipientsCsv, labelError, labels, attestations, amounts, assignedText, claimPolicy, expiryChoice, vesting, receiveAsRaw, allowExchangeDeposit, emailReceipts, reminderDays } satisfies SavedForm)
  }, [hydrated, savedFormKey, wizard.campaignId, wizard.step, draft, mode, recipientsCsv, labelError, labels, attestations, amounts, assignedText, claimPolicy, expiryChoice, vesting, receiveAsRaw, allowExchangeDeposit, emailReceipts, reminderDays])

  /*
   * Recovery phrase (#77). A REF, like the seeds in useWizard: the phrase must
   * not be part of anything React might serialise, and nothing but keygen
   * reads it, except the paper copy the organizer asks to see.
   */
  const phrase = useRef<string | null>(null)
  const [phraseConfirmed, setPhraseConfirmed] = useState(false)
  const [derivation, setDerivation] = useState<{ index: number; fingerprint: string } | null>(null)
  /** No backup key by choice: the saved file is then the only copy of the links. */
  const [backupSkipped, setBackupSkipped] = useState(false)
  const onSkipBackup = useCallback((skipped: boolean) => {
    phrase.current = null
    setPhraseConfirmed(false)
    setDerivation(null)
    setBackupSkipped(skipped)
    wizard.setError(null)
  }, [wizard])
  const onPhrase = useCallback((value: string) => {
    if (reissue?.keyFingerprint && phraseFingerprint(value) !== reissue.keyFingerprint) {
      wizard.setError('That is not the backup key this renewal was started with. Use the same passkey, or the 12 words saved for it.')
      setPhraseConfirmed(false)
      return
    }
    wizard.setError(null)
    phrase.current = value
    // A fresh 31-bit index per campaign, so two campaigns from one phrase never share a path.
    setDerivation({ index: reissue?.derivationIndex ?? randomCampaignIndex(), fingerprint: phraseFingerprint(value) })
    setPhraseConfirmed(true)
    setBackupSkipped(false)
  }, [reissue, wizard])

  const patch = useCallback((next: Partial<typeof draft>) => {
    if (next.linkCount !== undefined) setAmounts((previous) => previous.slice(0, Math.max(0, next.linkCount!)))
    setDraft((d) => ({ ...d, ...next }))
  }, [])
  const onAmount = useCallback((index: number, value: string) => {
    const next = updatePrizeAmount(amounts, index, value, draft.linkCount)
    setAmounts(next)
    if (hasPrizeAmountColumn(recipientsCsv)) setRecipientsCsv(buildRecipientListCsv(draft.linkCount, labels, attestations, next))
  }, [draft.linkCount, amounts, recipientsCsv, labels, attestations])
  const onResetAmounts = useCallback(() => {
    setAmounts([])
    if (hasPrizeAmountColumn(recipientsCsv)) setRecipientsCsv(buildRecipientListCsv(draft.linkCount, labels, attestations, []))
  }, [draft.linkCount, recipientsCsv, labels, attestations])

  /* Live reserve. SPEC.md §3.2 — never a constant in the UI. */
  useEffect(() => {
    let cancelled = false
    void fetch('/api/stellar/reserve')
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!cancelled && body) {
          setReservePerLink(body.reservePerLink)
          setSponsoredReservePerLink(body.sponsoredReservePerLink ?? null)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  /* The sender's balances, so step 1 can only offer assets they hold. */
  useEffect(() => {
    const key = draft.senderPublicKey
    if (!StrKey.isValidEd25519PublicKey(key)) return

    let cancelled = false
    const controller = new AbortController()
    const resultKey = `${draft.network}:${key}`
    void fetch(`/api/stellar/account?publicKey=${encodeURIComponent(key)}`, { signal: controller.signal })
      .then((r) => { if (!r.ok) throw new Error('Balance lookup unavailable'); return r.json() })
      .then((body) => {
        if (cancelled) return
        if (body.network && body.network !== draft.network) throw new Error('Balance network mismatch')
        setLookup({ key: resultKey, exists: body?.exists ?? false, balances: (body?.balances ?? []).map((balance: Balance & { availableBalance?: string }) => ({ ...balance, balance: balance.availableBalance ?? balance.balance })) })
      })
      .catch(() => {
        // Recorded against this key so the UI stops saying "checking…" — an
        // unreachable Horizon is an answer the sender needs, not a spinner.
        if (!cancelled) setLookup({ key: resultKey, exists: null, balances: EMPTY_BALANCES })
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [draft.senderPublicKey, draft.network, lookupVersion])

  /** The campaign expiry as the API receives it; tranche expiries must equal it exactly. */
  const expiresAtIso = useMemo(() => {
    const at = new Date(draft.expiresAt)
    return Number.isFinite(at.getTime()) ? at.toISOString() : null
  }, [draft.expiresAt])

  const vestingProblem = useMemo(() => {
    if (!vesting) return null
    if (!expiresAtIso) return 'Choose the campaign expiry first.'
    const planProblem = vestingPlanProblem(vesting, expiresAtIso)
    if (planProblem) return planProblem
    // Every distinct prize must split into valid tranches (none rounding down to zero).
    for (const total of new Set([draft.amountPerLink, ...amounts.slice(0, draft.linkCount).filter((a): a is string => a !== null)])) {
      if (!isStellarAmount(total)) continue
      const parsed = parseTrancheSchedule(splitIntoTranches(total, vesting, expiresAtIso), { total, campaignExpiresAt: new Date(expiresAtIso) })
      if (!parsed.ok) return `A ${total} ${draft.assetCode} prize cannot be split this way: ${parsed.error}.`
    }
    return null
  }, [vesting, expiresAtIso, draft.amountPerLink, draft.assetCode, draft.linkCount, amounts])

  const cost: CostBreakdown | null = useMemo(() => {
    if (!reservePerLink || !draft.amountPerLink || draft.linkCount < 1) return null
    try {
      return computeCost({
        amountPerLink: draft.amountPerLink,
        amounts: amounts.length > 0 ? amounts : undefined,
        linkCount: draft.linkCount,
        reservePerLink: sponsored ? (sponsoredReservePerLink ?? reservePerLink) : reservePerLink,
        sponsored,
        maxOpsPerBatch: config.maxOpsPerBatch,
        baseFeeStroops: config.baseFeeStroops,
        ...(vesting ? { tranchesPerLink: vesting.length } : {}),
      })
    } catch {
      // An amount that is not a number yet. Not an error to shout about while
      // the sender is still typing.
      return null
    }
  }, [reservePerLink, sponsoredReservePerLink, sponsored, draft.amountPerLink, draft.linkCount, amounts, config, vesting])

  const affordable = useMemo(() => {
    if (!cost || balances.length === 0) return null
    const native = balances.find((b) => b.assetIssuer === null) ?? null
    const chosen = balances.find(
      (b) => b.assetCode === draft.assetCode && (b.assetIssuer ?? '') === draft.assetIssuer,
    )
    return affordability(
      cost,
      { assetBalance: chosen?.balance ?? null, xlmBalance: native?.balance ?? null },
      draft.assetIssuer === '',
    )
  }, [cost, balances, draft.assetCode, draft.assetIssuer])

  /*
   * beforeunload during batching. SPEC.md §5.3.
   *
   * Armed only while batches are outstanding: a guard on every step trains the
   * sender to dismiss it, and then it is not there when it matters.
   */
  useEffect(() => {
    if (wizard.phase !== 'batching' && wizard.phase !== 'awaiting-download') return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Browsers show their own text; returnValue is what makes it appear.
      event.returnValue = 'Links that have not been signed yet will be lost.'
      return event.returnValue
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [wizard.phase])

  /** The name list decides how many links there are. */
  const onNames = useCallback((raw: string) => {
    setRecipientsCsv(raw)
    const parsed = parseLabels(raw, config.maxLinksPerCampaign)
    const next = parsed.ok ? parsed.labels : []
    setLabelError(parsed.ok || parsed.reason === 'empty' ? null : labelErrorMessage(parsed, config.maxLinksPerCampaign))
    // While a line is being corrected, keep everyone and their prizes as they were.
    if (!parsed.ok && parsed.reason !== 'empty') return
    setLabels(next)
    setAttestations(parsed.ok ? parsed.attestations ?? [] : [])
    setAmounts(parsed.ok && hasPrizeAmountColumn(raw) ? parsed.amounts ?? [] : carryAmounts(labels, next, amounts))
    setDraft((d) => ({ ...d, linkCount: next.length }))
  }, [config.maxLinksPerCampaign, labels, amounts])

  const onMode = useCallback((next: PeopleMode) => {
    if (next === mode) return
    setMode(next)
    if (next === 'names') return onNames(recipientsCsv)
    setLabels([])
    setAttestations([])
    setLabelError(null)
    setDraft((d) => ({ ...d, linkCount: Math.max(1, d.linkCount) }))
  }, [mode, onNames, recipientsCsv])

  /** With only a head count, the pasted list says how many people there are. */
  const onAssigned = useCallback((raw: string) => {
    setAssignedText(raw)
    const lines = raw.trimEnd().split(/\r?\n/).length
    if (mode === 'count' && raw.trim() !== '') setDraft((d) => ({ ...d, linkCount: Math.min(lines, config.maxLinksPerCampaign) }))
  }, [mode, config.maxLinksPerCampaign])

  /** A spreadsheet brings its own names and prizes, so it replaces the list from step 1. */
  const onImport = useCallback((rows: Omit<ImportedEmails, 'emails'>, values: string[]) => {
    const names = rows.labels.map((label) => label.replace(/\s+/g, ' '))
    const named = names.every(Boolean)
    setAssignedText(values.join('\n'))
    setLabels(names.some(Boolean) ? names : [])
    setAttestations(rows.attestations)
    setAmounts(rows.amounts.some((amount) => amount !== null) ? rows.amounts : [])
    setMode(named ? 'names' : 'count')
    setRecipientsCsv(named ? names.join('\n') : '')
    setLabelError(null)
    setDraft((d) => ({ ...d, linkCount: values.length }))
  }, [])

  const onGenerate = useCallback((): EphemeralKey[] | null => {
    wizard.setError(null)
    wizard.setPhase('generating')
    try {
      const invalidExpiry = expiryError(draft.expiresAt)
      if (invalidExpiry) throw new Error(`${invalidExpiry} Go back to change it.`)
      if (claimPolicy === 'email' && (template || !config.emailVerificationAvailable || emails.length !== draft.linkCount)) throw new Error('Every person needs an email address. Go back to add them.')
      if (claimPolicy === 'wallet' && wallets.length !== draft.linkCount) throw new Error('Every person needs a wallet address. Go back to add them.')
      const recovered = phrase.current !== null && derivation !== null ? { phrase: phrase.current, index: derivation.index } : null
      if (!recovered && !backupSkipped) throw new Error('Set up your backup key first, or skip it.')
      // CODE policy: a claim code is derived beside each key — from the phrase too, so a regenerated CSV carries it (#79).
      const options = { withCodes: claimPolicy === 'code', ...(claimPolicy === 'email' ? { recipientEmails: emails } : {}), ...(claimPolicy === 'wallet' ? { recipientPublicKeys: wallets } : {}) }
      const keys = recovered
        ? deriveEphemeralKeys(recovered.phrase, recovered.index, draft.linkCount, labels, attestations, amounts, options)
        : generateEphemeralKeys(draft.linkCount, labels, attestations, amounts, options)
      wizard.replaceKeys(keys)
      wizard.setPhase('awaiting-download')
      return keys
    } catch (error) {
      wizard.setPhase('editing')
      wizard.setError(error instanceof Error ? error.message : 'The links could not be made.')
      return null
    }
  }, [draft.linkCount, draft.expiresAt, labels, attestations, amounts, wizard, derivation, backupSkipped, claimPolicy, wallets, emails, config.emailVerificationAvailable, template])

  /* THE GATE. Only this can open it, and only after the file is written. */
  const onDownload = useCallback((keys: EphemeralKey[], format: 'xlsx' | 'csv' = 'xlsx'): boolean => {
    try {
      const result = triggerDownload(keys, campaignName, config.appUrl, claimPolicy === 'code', format === 'xlsx' ? { amount: draft.amountPerLink, assetCode: draft.assetCode } : null)
      setFilename(result.filename)
      if (result.fired) wizard.markDownloaded()
      return result.fired
    } catch (error) {
      wizard.setError(error instanceof Error ? error.message : 'The file could not be saved. Nothing has been paid.')
      return false
    }
  }, [wizard, campaignName, draft.amountPerLink, draft.assetCode, config.appUrl, claimPolicy])

  /** `keys` and `saved` are passed in because this can run in the same click that made them. */
  const onSign = useCallback(async (keys: EphemeralKey[], saved: boolean, fileFound = false) => {
    // The backup key stands in for "I found the file": it can remake every link in it.
    if (signingInProgress.current || !canContinuePastExport(saved, keys, phrase.current !== null || fileFound)) return
    wizard.setError(null)
    const invalidExpiry = expiryError(draft.expiresAt)
    if (invalidExpiry) {
      wizard.setError(`${invalidExpiry} Go back to change it.`)
      return
    }
    signingInProgress.current = true
    try {
      // Claim synchronously before step-up/network awaits, so double taps cannot start another run.
      if (!(await stepUp.ensure())) return
      wizard.setPhase('batching')
      const address = await connectWallet(draft.network, { reuseSession: true })
      if (address !== draft.senderPublicKey) {
        wizard.setPhase('awaiting-download')
        wizard.setError('That wallet is signed in to a different account than the funding account.')
        return
      }

      /*
       * A prepared run (#82) already has its DRAFT campaign — a schedule or
       * "Run now" made it with these terms — so links are registered to it
       * rather than to a new one. Otherwise a campaign from a template is a
       * MANUAL run, recorded as such.
       */
      const campaignId = wizard.campaignId ?? reissue?.draftCampaignId ?? (template?.draftCampaignId
        ? template.draftCampaignId
        : await createCampaign({ ...draft, name: campaignName }, keys.length, derivation, claimPolicy, reminderDays, claimPolicy === 'wallet' ? [] : receiveAs, claimPolicy === 'wallet' ? false : allowExchangeDeposit, template?.templateId ?? null, emailReceipts, claimPolicy === 'wallet' ? walletRecipientSnapshot({ labels, wallets, attestations, amounts }) : claimPolicy === 'email' ? emailRecipientSnapshot({ labels, emails, attestations, amounts }) : buildRecipientListCsv(draft.linkCount, labels, attestations, amounts), reissue?.id ?? null)
      )
      wizard.setCampaignId(campaignId)
      // Not left to the effect above: nothing may be paid while a copy of the form remains.
      if (config.savedFormKey) clearForm(config.savedFormKey)
      if (registeredCampaign.current !== campaignId) {
        const registered = reissue?.registeredPublicKeys ?? []
        if (registered.length > 0) {
          if (registered.length !== keys.length || keys.some((key) => !registered.includes(key.publicKey))) throw new PrepareRefused('These links do not match this renewal. Use the backup key it was started with.')
          if (claimPolicy === 'wallet' || claimPolicy === 'email') await registerLinks(campaignId, keys)
        } else {
          const iso = new Date(draft.expiresAt).toISOString()
          await registerLinks(campaignId, keys, vesting ? keys.map((key) => splitIntoTranches(key.amount ?? draft.amountPerLink, vesting, iso)) : undefined)
        }
        registeredCampaign.current = campaignId
      }
      // The download happened locally before this action. Record only that fact;
      // neither the CSV nor its secrets cross this boundary.
      const exported = await fetch(`/api/campaigns/${campaignId}/export`, { method: 'POST' })
      if (!exported.ok) throw new PrepareRefused((await problemDetail(exported)) ?? 'The link backup could not be recorded. Funding has not started.')

      const total = cost?.signatures ?? 1
      wizard.setProgress({ signed: 0, total, failed: 0 })

      let signed = 0
      let failed = 0
      for (let i = 0; i < total; i += 1) {
        const prepared = await prepareBatch(campaignId)
        if (!prepared) break // exhausted: every batch already submitted
        try {
          const signedXdr = await signEnvelope(prepared.xdr, draft.network, draft.senderPublicKey)
          await submitFundingBatch({ campaignId, sequence: prepared.sequence, signedXdr, network: draft.network })
          signed += 1
          wizard.setProgress({ signed, total, failed })
          await waitForBatchConfirmation(campaignId, prepared.sequence)
        } catch (error) {
          failed += 1
          wizard.setError(await walletErrorMessage(error))
          wizard.setProgress({ signed, total, failed })
          break // Resolve this batch before requesting another wallet signature.
        }
        wizard.setProgress({ signed, total, failed })
      }

      if (failed === 0) wizard.setError(null)
      wizard.setPhase(failed > 0 ? 'partial' : 'complete')
      wizard.setStep(3)
    } catch (error) {
      wizard.setPhase('awaiting-download')
      wizard.setError(error instanceof PrepareRefused ? error.message : await walletErrorMessage(error))
    } finally {
      signingInProgress.current = false
    }
  }, [wizard, draft, campaignName, cost, stepUp, derivation, claimPolicy, reminderDays, receiveAs, allowExchangeDeposit, template, emailReceipts, labels, attestations, amounts, reissue, wallets, emails, vesting, config.savedFormKey])

  /** One click: make the links, save the file, then pay. In that order, always. */
  const onCreate = useCallback(async () => {
    const keys = wizard.keys.length > 0 ? wizard.keys : onGenerate()
    if (!keys) return
    // A second try after a wallet problem already has its file.
    const saved = wizard.downloaded || onDownload(keys)
    // Without a backup key this stops here until they say the file is there (askForFile).
    if (saved) await onSign(keys, saved, wizard.exportConfirmed)
  }, [wizard.keys, wizard.downloaded, wizard.exportConfirmed, onGenerate, onDownload, onSign])

  const askForFile = backupSkipped && wizard.downloaded && !wizard.exportConfirmed
  const onFileFound = useCallback(() => {
    wizard.confirmExport(true)
    void onSign(wizard.keys, wizard.downloaded, true)
  }, [wizard, onSign])

  const onFinish = useCallback(() => {
    router.push(wizard.campaignId ? `/campaigns/${wizard.campaignId}` : '/dashboard')
  }, [router, wizard.campaignId])

  /*
   * Follow the desktop wallet (#151). Before keys exist the
   * funding account follows a switched wallet account; afterwards the terms
   * are fixed, so a switched account is reported and signing refuses it.
   */
  const walletNotice = !walletState ? null
    : walletState.networkProblem ? { text: walletState.networkProblem, blocking: true }
      : walletState.address !== draft.senderPublicKey ? { text: `Varial Wallet is now on another account. Switch back to ${draft.senderPublicKey.slice(0, 4)}…${draft.senderPublicKey.slice(-4)} to fund this campaign.`, blocking: true }
        : null

  const canAdvance = useMemo(() => {
    const amountsValid = [draft.amountPerLink, ...amounts.slice(0, draft.linkCount)].every((amount) => amount === null || isStellarAmount(amount))
    if (wizard.step === 0) {
      return draft.linkCount >= 1 && draft.linkCount <= config.maxLinksPerCampaign && amountsValid && labelError === null
    }
    if (wizard.step === 1) {
      return (
        expiryError(draft.expiresAt, expiryNow) === null &&
        (claimPolicy !== 'email' || (!template && config.emailVerificationAvailable === true && emails.length === draft.linkCount)) &&
        (claimPolicy !== 'wallet' || wallets.length === draft.linkCount) &&
        (claimPolicy === 'wallet' || receiveAsError === null) &&
        vestingProblem === null
      )
    }
    return false
  }, [wizard.step, draft, amounts, expiryNow, config.maxLinksPerCampaign, labelError, receiveAsError, claimPolicy, wallets, emails, config.emailVerificationAvailable, template, vestingProblem])

  const onConnect = useCallback(async () => {
    if (connectionInProgress.current) return
    connectionInProgress.current = true
    setWalletConnecting(true)
    wizard.setError(null)
    try {
      const address = await connectWallet(draft.network)
      patch({ senderPublicKey: address })
      stopWatching.current?.()
      setWalletState(null)
      stopWatching.current = await watchWallet(draft.network, (state) => {
        setWalletState(state)
        if (!keysExist.current && !state.networkProblem) patch({ senderPublicKey: state.address })
      })
    }
    catch (error) { wizard.setError(await walletErrorMessage(error)) }
    finally { connectionInProgress.current = false; setWalletConnecting(false) }
  }, [wizard, draft.network, patch])

  /*
   * Back stays available on Check and pay until batches are in
   * flight, and it DISCARDS the generated keys, which shuts the
   * gate: a file already saved describes links that no longer
   * exist. A campaign this wizard already created is left behind
   * too, with a new key path, so changed terms can never be paid
   * into the old one.
   */
  const back = wizard.step === 0 ? null : (
    <Button
      type="button"
      variant="tertiary"
      disabled={wizard.phase === 'batching'}
      onClick={() => {
        if (wizard.campaignId && !reissue && !locked) {
          wizard.setCampaignId(null)
          registeredCampaign.current = null
          setDerivation((d) => d && { ...d, index: randomCampaignIndex() })
        }
        wizard.replaceKeys([])
        wizard.setPhase('editing')
        wizard.setError(null)
        wizard.setStep(wizard.step - 1)
      }}
    >
      Back
    </Button>
  )

  return (
    <div className="campaign-workflow">
      {template && (
        <div className="mb-lg rounded-lg border border-outline-variant/50 bg-surface-container p-md" data-testid="template-banner">
          <p className="text-label-md font-semibold text-on-surface">
            {template.draftCampaignId ? `Prepared run of “${template.templateName}”` : `From template “${template.templateName}”`}
          </p>
          <p className="mt-1 text-body-md text-on-surface-variant">
            {template.draftCampaignId
              ? 'Everything is filled in from the template and cannot change here. Check it, then pay. Nothing has been sent yet.'
              : 'The amounts and people are filled in from the template. Everyone gets a new link.'}
          </p>
        </div>
      )}
      {reissue && (
        <div className="mb-lg rounded-lg border border-outline-variant/50 bg-surface-container p-md">
          <p className="text-label-md font-semibold text-on-surface">Renewing {reissue.outstanding} returned {reissue.outstanding === 1 ? 'link' : 'links'} of “{reissue.name}”</p>
          <p className="mt-1 text-body-md text-on-surface-variant">
            This sends the {reissue.budget} {reissue.assetCode} that came back to you, with new links and a new deadline. The old links no longer work, so send people the new ones.
          </p>
        </div>
      )}
      {saved && wizard.step === saved.step && !wizard.campaignId && (
        <div className="mb-lg flex flex-wrap items-center justify-between gap-sm rounded-lg border border-outline-variant/50 bg-surface-container p-md" data-testid="form-restored">
          <p role="status" className="text-body-md text-on-surface">
            {clearing ? 'Clear everything you filled in?' : 'We brought back the form you were filling in.'}
          </p>
          {clearing ? (
            <div className="flex flex-wrap gap-sm">
              <Button type="button" onClick={onStartOver} data-testid="form-clear">Yes, clear it</Button>
              <Button type="button" variant="tertiary" onClick={() => setClearing(false)}>Keep it</Button>
            </div>
          ) : (
            <Button type="button" variant="tertiary" disabled={wizard.keys.length > 0} onClick={() => setClearing(true)} data-testid="form-start-over">Start over</Button>
          )}
        </div>
      )}
      <StepProgress current={wizard.step} titles={PROGRESS} />

      <fieldset ref={stepPanel} tabIndex={-1} aria-label={STEPS[wizard.step]}
        disabled={!hydrated} aria-busy={!hydrated} data-testid="wizard-interactive" className="flex min-w-0 flex-col gap-lg outline-none">
        {wizard.step < 3 && <h1 className="text-headline-lg text-primary">{STEPS[wizard.step]}</h1>}
        {/*
          * A prepared run (#82): the draft's terms and list are fixed — the
          * link count, policy, sender and asset are already the campaign's
          * and the server would refuse anything else at registration or
          * signing. Every field in both steps is disabled; the banner says why.
          */}
        <fieldset disabled={locked || !!reissue?.draftCampaignId || (reissue !== null && wizard.step === 0)} className="contents" data-testid={locked ? 'terms-locked' : undefined}>
          {wizard.step === 0 && (
            <WhatStep
              stellar={config.stellar} networkWorkspaces={config.networkWorkspaces}
              draft={draft} onChange={patch} balances={balances}
              mode={mode} onMode={onMode} namesText={recipientsCsv} onNames={onNames} labels={labels} labelError={labelError}
              amounts={amounts} onAmount={onAmount} onResetAmounts={onResetAmounts}
              cost={cost} maxLinks={config.maxLinksPerCampaign} renewal={reissue !== null}
            />
          )}
          {wizard.step === 1 && (
            <WhoStep
              draft={draft} maxLinks={config.maxLinksPerCampaign} labels={labels}
              claimPolicy={claimPolicy}
              onClaimPolicy={(policy) => {
                setClaimPolicy(policy)
                if (policy === 'email') setReminderDays([])
                else setEmailReceipts(false)
                if (policy !== claimPolicy) setAssignedText('')
              }}
              emailAvailable={config.emailVerificationAvailable && !template}
              assignedText={assignedText} assignedError={assigned.error} onAssigned={onAssigned}
              onEmailImport={(rows: ImportedEmails) => onImport(rows, rows.emails)}
              onWalletImport={(rows: ImportedRecipients) => onImport(rows, rows.wallets)}
              expiryChoice={expiryChoice} expiryError={expiryError(draft.expiresAt, expiryNow)}
              onExpiry={(value, choice) => {
                patch({ expiresAt: value })
                setExpiryChoice(choice)
                setExpiryNow(Date.now())
              }}
              needsAttention={vestingProblem !== null || (receiveAsError !== null && claimPolicy !== 'wallet')}
              vesting={
                // Renewals keep their returned terms and templates do not carry a schedule, so neither offers vesting.
                reissue === null && template === null
                  ? <VestingSchedule plan={vesting} expiresAt={expiresAtIso} problem={vestingProblem} onChange={setVesting} />
                  : null
              }
              receiveAsRaw={receiveAsRaw} receiveAsError={receiveAsError} onReceiveAs={onReceiveAs}
              allowExchangeDeposit={allowExchangeDeposit} onAllowExchangeDeposit={setAllowExchangeDeposit}
              emailReceipts={emailReceipts} onEmailReceipts={setEmailReceipts}
              reminderAvailable={config.legacyEmailDeliveryAvailable} reminderDays={reminderDays} onReminderDays={setReminderDays}
            />
          )}
        </fieldset>
        {wizard.step === 2 && stepUp.panel}
        {wizard.step === 2 && (
          <CheckStep
            draft={draft} labels={labels} amounts={amounts} assigned={assigned.values} assignedError={assigned.error} claimPolicy={claimPolicy}
            cost={cost} affordable={affordable} balances={balances} screening={config.screening}
            accountExists={accountExists} checking={checking} lookupFailed={complete && fresh && accountExists === null}
            onRetryBalance={() => { setLookup({ key: '', exists: null, balances: EMPTY_BALANCES }); setLookupVersion((version) => version + 1) }}
            fixedAccount={reissue !== null || locked}
            onAccount={(senderPublicKey) => patch({ senderPublicKey })}
            onConnect={() => void onConnect()} walletConnecting={walletConnecting} walletNotice={walletNotice}
            backupReady={phraseConfirmed} onPhrase={onPhrase} showPhrase={() => phrase.current}
            // A renewal that was started before must be finished with the key it was started with.
            backupSkipped={backupSkipped} onSkipBackup={reissue === null ? onSkipBackup : null}
            newCampaignInstead={reissue !== null && !reissue.draftCampaignId}
            savedFile={askForFile ? filename : null} onFileFound={onFileFound} onSaveAgain={() => onDownload(wizard.keys)}
            phase={wizard.phase} progress={wizard.progress} started={wizard.keys.length > 0} error={wizard.error}
            onCreate={() => void onCreate()} back={back}
          />
        )}
        {wizard.step === 3 && (
          <LinksStep
            keys={wizard.keys} appUrl={config.appUrl} amountPerLink={draft.amountPerLink} assetCode={draft.assetCode}
            recoverable={!backupSkipped} complete={wizard.phase === 'complete'} progress={wizard.progress} error={wizard.error} filename={filename}
            onDownload={(format) => onDownload(wizard.keys, format)} onFinish={onFinish}
          />
        )}

        {wizard.step < 2 && (
          <div className="flex items-center justify-between gap-md">
            {back ?? <span />}
            <Button
              type="button"
              disabled={!canAdvance}
              data-testid="next-step"
              className="px-lg"
              onClick={() => {
                setExpiryNow(Date.now())
                if (wizard.step === 1 && expiryError(draft.expiresAt)) return
                wizard.setStep(wizard.step + 1)
              }}
            >
              Next
            </Button>
          </div>
        )}
      </fieldset>
    </div>
  )
}

/* ── server calls. Public halves only. ─────────────────────────────────── */

function idempotencyKey(): string {
  return crypto.randomUUID()
}

async function createCampaign(
  draft: { name: string; network: string; senderPublicKey: string; assetCode: string; assetIssuer: string; amountPerLink: string; expiresAt: string },
  linkCount: number,
  derivation: { index: number; fingerprint: string } | null,
  claimPolicy: ClaimPolicy = 'open',
  reminderDaysBefore: number[] = [],
  receiveAs: ReceiveAsEntry[] = [],
  allowExchangeDeposit = false,
  templateId: string | null = null,
  emailReceipts = false,
  recipientsCsv = '',
  renewalOfId: string | null = null,
): Promise<string> {
  const response = await fetch('/api/campaigns', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey() },
    body: JSON.stringify({
      name: draft.name,
      ...(renewalOfId ? { renewalOfId } : {}),
      network: draft.network,
      senderPublicKey: draft.senderPublicKey,
      assetCode: draft.assetCode,
      assetIssuer: draft.assetIssuer === '' ? undefined : draft.assetIssuer,
      amountPerLink: draft.amountPerLink,
      linkCount,
      expiresAt: new Date(draft.expiresAt).toISOString(),
      // The path index and a PUBLIC-key fingerprint (#77). Never the phrase.
      ...(derivation ? { derivationIndex: derivation.index, keyFingerprint: derivation.fingerprint } : {}),
      ...(claimPolicy !== 'open' ? { claimPolicy } : {}),
      ...(reminderDaysBefore.length > 0 ? { reminderDaysBefore } : {}),
      // Omitted entirely when empty, so the request is what it always was.
      ...(receiveAs.length > 0 ? { receiveAs } : {}),
      ...(allowExchangeDeposit ? { allowExchangeDeposit } : {}),
      // A campaign from a template (#82) is recorded as a manual run of it.
      ...(templateId ? { templateId, recipientsCsv } : {}),
      ...(emailReceipts ? { emailReceipts } : {}),
    }),
  })
  if (!response.ok) throw new Error((await problemDetail(response)) ?? 'The campaign could not be created.')
  return (await response.json()).id as string
}

/** ONLY the public halves leave the browser. AGENT.md §1. */
async function registerLinks(campaignId: string, keys: Parameters<typeof publicHalves>[0], tranches?: TrancheInput[][]): Promise<void> {
  const response = await fetch(`/api/campaigns/${campaignId}/links`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey() },
    body: JSON.stringify({ ...publicHalves(keys), ...(tranches ? { tranches } : {}) }),
  })
  if (!response.ok) throw new Error((await problemDetail(response)) ?? 'The links could not be registered.')
}

/* ── helpers ───────────────────────────────────────────────────────────── */

function defaultExpiry(): string {
  return presetExpiry('7d')
}

function labelErrorMessage(
  parsed: Exclude<ReturnType<typeof parseLabels>, { ok: true }>,
  linkCount: number,
): string {
  switch (parsed.reason) {
    case 'seed':
      return `Line ${parsed.line} is a secret key. Kleym never accepts one — remove it, and treat that key as compromised.`
    case 'address':
      return `Line ${parsed.line} is a Stellar address. To send to a wallet, put a name here and choose “Only a specific wallet” in the next step.`
    case 'too-many':
      return `${parsed.found} names is over the limit of ${linkCount}.`
    case 'too-long':
      return `Line ${parsed.line}: the ${parsed.column} column is over ${parsed.allowed} characters.`
    case 'amount':
      return `Line ${parsed.line}: the prize amount is invalid. Use a positive amount within the Stellar limit, with up to seven decimal places, or leave the cell blank for the default.`
    case 'empty':
      return 'No names found.'
  }
}
