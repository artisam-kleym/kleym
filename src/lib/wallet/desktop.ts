'use client'

/** Desktop-only Varial Wallet adapter. Mobile WalletConnect and Lantern remain separate transports. */
import { Networks } from '@stellar/stellar-sdk'
export { Networks }

/**
 * Follows the extension's active account and network (#151) by polling it,
 * as @stellar/freighter-api's WatchWalletChanges does. Read-only: no access
 * prompt, no signature. The address is empty while the wallet is locked or on
 * a network where this site has not been approved. Returns a stop function.
 */
export async function watchDesktopWallet(onChange: (state: { address: string; networkPassphrase: string }) => void, intervalMs = 1000): Promise<() => void> {
  const { WatchWalletChanges } = await api()
  const watcher = new WatchWalletChanges(intervalMs)
  watcher.watch(({ address, networkPassphrase, error }) => {
    if (!error && networkPassphrase) onChange({ address, networkPassphrase })
  })
  return () => watcher.stop()
}

const missing = () => new Error('Open Varial Wallet in this desktop browser, unlock it, then try again.')
const api = () => import('@stellar/freighter-api')

export class FreighterDesktop {
  async isAvailable() {
    const stellar = typeof window === 'undefined' ? undefined : (window as Window & { stellar?: { provider?: string; platform?: string } }).stellar
    if (stellar?.provider === 'freighter' && stellar.platform === 'mobile') return false
    try {
      const result = await (await api()).isConnected()
      return !result.error && result.isConnected
    } catch { return false }
  }
  private async availableApi() {
    if (!await this.isAvailable()) throw missing()
    return api()
  }
  async getAddress(options: { skipRequestAccess?: boolean } = {}) {
    const freighter = await this.availableApi()
    if (!options.skipRequestAccess) {
      const access = await freighter.requestAccess()
      if (access.error) throw access.error
    }
    const result = await freighter.getAddress()
    if (result.error) throw result.error
    if (!result.address) throw new Error('Varial Wallet did not return an address. Connect your wallet and try again.')
    return { address: result.address }
  }
  async getNetwork() {
    const result = await (await this.availableApi()).getNetwork()
    if (result.error) throw result.error
    return { network: result.network, networkPassphrase: result.networkPassphrase }
  }
  async signTransaction(xdr: string, options: { address: string; networkPassphrase: string }) {
    const result = await (await this.availableApi()).signTransaction(xdr, options)
    if (result.error) throw result.error
    return { signedTxXdr: result.signedTxXdr, signerAddress: result.signerAddress }
  }
}
