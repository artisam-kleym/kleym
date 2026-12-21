/** Stellar Expert, per network. */
export function explorerTxUrl(network: string, hash: string): string {
  return `https://stellar.expert/explorer/${network === 'public' ? 'public' : 'testnet'}/tx/${hash}`
}
