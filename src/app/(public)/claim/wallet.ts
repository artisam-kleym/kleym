'use client'

import 'client-only'
import { connectLantern, lanternParentOrigin, signLantern } from '@/lib/wallet/lantern'

/** Separate claim dependency boundary: no modal or key storage. */
type Network = 'testnet' | 'public'
let transport: 'desktop' | 'mobile' = 'desktop'

export async function connectMobileWallet(network: Network, config: import('@/lib/wallet/mobile').MobileWalletConfig, onUri: (uri: string) => void, signal: AbortSignal) {
  const { connectMobile } = await import('@/lib/wallet/mobile')
  const address = await connectMobile(network, config, onUri, signal)
  transport = 'mobile'
  return address
}

export async function selectDesktopWallet() {
  transport = 'desktop'
  const { disconnectMobile } = await import('@/lib/wallet/mobile')
  await disconnectMobile()
}

async function adapter(network: Network) {
  const { FreighterDesktop, Networks } = await import('@/lib/wallet/desktop')
  const wallet = new FreighterDesktop()
  const passphrase = network === 'public' ? Networks.PUBLIC : Networks.TESTNET
  if (!(await wallet.isAvailable())) throw new Error('Open Varial Wallet in this desktop browser, unlock it, then try again.')
  return { wallet, passphrase }
}

async function checkNetwork(wallet: Awaited<ReturnType<typeof adapter>>['wallet'], passphrase: string, network: Network) {
  if ((await wallet.getNetwork()).networkPassphrase !== passphrase) {
    throw new Error(`Switch Varial Wallet to ${network === 'testnet' ? 'Testnet' : 'Mainnet'}, then try again.`)
  }
}

/**
 * Desktop only (#151): reports the wallet's current account, and a network
 * problem when it is on another network. Phone and Lantern sessions are
 * re-checked at signing instead. Returns a stop function.
 */
export async function watchWallet(network: Network, onChange: (state: { address: string; networkProblem: string | null }) => void): Promise<() => void> {
  if (lanternParentOrigin() || transport === 'mobile') return () => undefined
  const { watchDesktopWallet, Networks } = await import('@/lib/wallet/desktop')
  const passphrase = network === 'public' ? Networks.PUBLIC : Networks.TESTNET
  return watchDesktopWallet(({ address, networkPassphrase }) => {
    const networkProblem = networkPassphrase === passphrase ? null : `Switch Varial Wallet to ${network === 'testnet' ? 'Testnet' : 'Mainnet'}. Kleym will not prepare a transaction on another network.`
    // A wrong network is reported even without an address: Varial hides it there until the site is approved.
    if (address || networkProblem) onChange({ address, networkProblem })
  })
}

/** Connecting is an explicit access request, never a signature or submission. */
export async function connectWallet(network: Network): Promise<string> {
  if (lanternParentOrigin()) return connectLantern(network)
  if (transport === 'mobile') return (await import('@/lib/wallet/mobile')).mobileAddress(network)
  const { wallet, passphrase } = await adapter(network)
  const { address } = await wallet.getAddress({})
  await checkNetwork(wallet, passphrase, network)
  return address
}

/** Server verification still binds the exact envelope, signer and network. */
export async function signBatch(xdr: string, network: Network, recipientPublicKey: string, onMobileRequestSent?: () => void): Promise<string> {
  if (lanternParentOrigin()) return signLantern(xdr, network, recipientPublicKey)
  if (transport === 'mobile') return (await import('@/lib/wallet/mobile')).signMobile(xdr, network, recipientPublicKey, onMobileRequestSent)
  const { wallet, passphrase } = await adapter(network)
  await checkNetwork(wallet, passphrase, network)
  const { signedTxXdr, signerAddress } = await wallet.signTransaction(xdr, {
    address: recipientPublicKey, networkPassphrase: passphrase,
  })
  if (!signedTxXdr) throw new Error('Varial Wallet did not return a signed transaction.')
  if (signerAddress && signerAddress !== recipientPublicKey) throw new Error('Varial Wallet signed with a different account. Select the recipient account and try again.')
  return signedTxXdr
}

/** Parse adapter errors without loading the modal and masking the original error. */
export async function walletErrorMessage(error: unknown): Promise<string> {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error && 'message' in error && typeof error.message === 'string') return error.message
  return 'The wallet did not complete the request.'
}
