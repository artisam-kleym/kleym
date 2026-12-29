/**
 * Horizon access and live protocol values. SPEC.md §3.2, §3.5.
 *
 * Constructed lazily, for the reason in lib/db/client.ts: route handlers are
 * evaluated during `next build`, and reading config at module scope would make
 * the build require an environment again.
 *
 * The chain is authoritative (AGENT.md §4.2). Everything here reads from
 * Horizon; nothing here trusts the database.
 */
import { Asset, Horizon } from '@stellar/stellar-sdk'
import Decimal from 'decimal.js'
import { env } from '@/lib/config/env'

let cached: Horizon.Server | undefined

export function horizon(): Horizon.Server {
  // Plain HTTP only to a loopback address: the verify scripts stand in a
  // local Horizon (#51). A production URL is HTTPS and gets no allowance.
  return (cached ??= new Horizon.Server(env.HORIZON_URL, { allowHttp: isLoopback(env.HORIZON_URL) }))
}

/** Read the provider's actual identity at every prepare/submit boundary.
 * Only concurrent probes share a promise; a changed proxy is checked again.
 * A missing identity is a refusal, never an assumption based on hostname.
 */
let networkProbe: Promise<void> | undefined
export async function assertHorizonNetwork(): Promise<void> {
  networkProbe ??= fetch(env.HORIZON_URL, { signal: AbortSignal.timeout(5_000), cache: 'no-store' }).then(async (response) => {
    if (!response.ok) throw new Error('Horizon network identity could not be read')
    const root = await response.json() as { network_passphrase?: unknown }
    if (root.network_passphrase !== env.NETWORK_PASSPHRASE) {
      throw new Error('Horizon network identity does not match deployment configuration')
    }
  }).finally(() => { networkProbe = undefined })
  await networkProbe
}

function isLoopback(url: string): boolean {
  try {
    const { hostname } = new URL(url)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
  } catch {
    return false
  }
}

/** The campaign's asset. `assetIssuer` is null exactly when the asset is XLM. */
export function assetOf(campaign: { assetCode: string; assetIssuer: string | null }): Asset {
  return campaign.assetIssuer === null
    ? Asset.native()
    : new Asset(campaign.assetCode, campaign.assetIssuer)
}

/**
 * Base reserve, in XLM, read from the last closed ledger.
 *
 * SPEC.md §3.2 is explicit that this must come from the protocol at runtime.
 * It is 0.5 XLM today and has changed before; a hardcoded 0.5 would quietly
 * under-fund every campaign the day it changes, and the sender is the one who
 * pays. Not cached — a wrong reserve costs more than a Horizon round trip.
 */
export async function baseReserve(): Promise<Decimal> {
  const page = await horizon().ledgers().order('desc').limit(1).call()
  const record = page.records[0]
  if (!record) throw new Error('Horizon returned no ledgers')

  // Horizon exposes stroops on recent protocol versions and XLM on older ones.
  const stroops = (record as unknown as { base_reserve_in_stroops?: number })
    .base_reserve_in_stroops
  if (typeof stroops === 'number') return new Decimal(stroops).div(1e7)

  const xlm = (record as unknown as { base_reserve?: string }).base_reserve
  if (xlm !== undefined) return new Decimal(xlm)

  throw new Error('Horizon ledger record carried no base reserve')
}

/**
 * XLM the sender locks per link.
 *
 * A ClaimableBalanceEntry costs one base reserve for the entry plus one per
 * claimant, and Kleym always writes two claimants (SPEC.md §3.2) — the
 * recipient before expiry and the sender after. Derived rather than stated so
 * that adding a claimant cannot silently under-charge.
 */
export function reservePerLink(base: Decimal, claimants: number): Decimal {
  return base.times(1 + claimants)
}

/** Whether an account exists on the ledger. A 404 is an answer, not a failure. */
export async function accountExists(publicKey: string): Promise<boolean> {
  try {
    await horizon().loadAccount(publicKey)
    return true
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return false
    throw error
  }
}

/** Whether `publicKey` holds a trustline for `asset`. Native needs none. */
export async function hasTrustline(publicKey: string, asset: Asset): Promise<boolean> {
  if (asset.isNative()) return true
  try {
    const account = await horizon().loadAccount(publicKey)
    return account.balances.some(
      (balance) =>
        'asset_code' in balance &&
        balance.asset_code === asset.getCode() &&
        balance.asset_issuer === asset.getIssuer(),
    )
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return false
    throw error
  }
}

/** What the ledger says about an account that is to receive `asset` with nothing to sign (#163). */
export interface RecipientReadiness {
  exists: boolean
  /** Holds a trustline for the asset (always true for XLM). */
  trusts: boolean
  /** The issuer allows the trustline to receive (true when no authorization is required). */
  authorized: boolean
  /** The trustline's limit leaves room for `amount`. */
  room: boolean
}

/**
 * One read of the account, for a typed-address claim: it must already exist
 * and accept `amount` of `asset`, because nothing in the claim may need the
 * recipient's signature. Amounts are compared with Decimal (AGENT.md §4.1).
 */
export async function recipientReadiness(publicKey: string, asset: Asset, amount: string): Promise<RecipientReadiness> {
  let account: Horizon.AccountResponse
  try {
    account = await horizon().loadAccount(publicKey)
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return { exists: false, trusts: false, authorized: false, room: false }
    throw error
  }
  return readinessOf(account.balances as unknown as TrustlineRow[], asset, amount)
}

/** One balance line as Horizon returns it; only the fields readiness needs. */
export interface TrustlineRow { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string; limit?: string; buying_liabilities?: string; is_authorized?: boolean }

/**
 * Readiness from an existing account's balance lines. A trustline is credited
 * only while `balance + buying_liabilities + amount ≤ limit`, so open buy
 * offers count against the room; a line authorized only to maintain
 * liabilities cannot receive.
 */
export function readinessOf(balances: TrustlineRow[], asset: Asset, amount: string): RecipientReadiness {
  if (asset.isNative()) return { exists: true, trusts: true, authorized: true, room: true }
  const line = balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer())
  if (!line) return { exists: true, trusts: false, authorized: false, room: false }
  return {
    exists: true,
    trusts: true,
    authorized: line.is_authorized !== false,
    room: line.limit === undefined || new Decimal(line.limit).minus(line.balance).minus(line.buying_liabilities ?? '0').gte(amount),
  }
}

/**
 * The sponsor's spendable XLM — total balance minus the reserve it must retain.
 *
 * Sponsoring does not SPEND XLM; it raises the sponsor's minimum balance. The
 * #1 spike's first run asserted on balance and passed two permutations that
 * were leaking reserve, because the transactions were right and the assertion
 * was measuring the wrong thing. The obligation is
 * `(2 + subentry_count + num_sponsoring − num_sponsored) × base_reserve`.
 */
export async function sponsorSpendable(publicKey: string): Promise<Decimal> {
  const [account, reserve] = await Promise.all([horizon().loadAccount(publicKey), baseReserve()])
  return spendableNative(account, reserve)
}

/** Request-local calculation; callers must obtain fresh ledger/account observations. */
export function spendableNative(account: Pick<Horizon.AccountResponse, 'balances' | 'subentry_count' | 'num_sponsoring' | 'num_sponsored'>, reserve: Decimal): Decimal {
  const native = account.balances.find((balance) => balance.asset_type === 'native')
  const total = new Decimal(native?.balance ?? 0)

  const record = account as unknown as {
    subentry_count?: number
    num_sponsoring?: number
    num_sponsored?: number
  }
  const entries = new Decimal(2)
    .plus(record.subentry_count ?? 0)
    .plus(record.num_sponsoring ?? 0)
    .minus(record.num_sponsored ?? 0)

  return total.minus(entries.times(reserve)).minus(native?.selling_liabilities ?? 0)
}

/**
 * A claimable balance as the ledger holds it, or null if it is not there.
 *
 * `null` is the answer that matters: AGENT.md §4.2 says the chain is
 * authoritative, so a database row saying ACTIVE is not authorisation to build
 * a claim against a balance that has been claimed or reclaimed already.
 */
export async function loadClaimableBalance(balanceId: string): Promise<{
  id: string
  asset: string
  amount: string
  claimants: { destination: string; predicate: unknown }[]
} | null> {
  try {
    const record = await horizon().claimableBalances().claimableBalance(balanceId).call()
    return {
      id: record.id,
      asset: record.asset,
      amount: record.amount,
      claimants: record.claimants.map((claimant) => ({
        destination: claimant.destination,
        predicate: claimant.predicate,
      })),
    }
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status
    if (status === 404 || (error as { name?: string })?.name === 'NotFoundError') return null
    throw error
  }
}
