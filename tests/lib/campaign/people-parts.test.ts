/** The organizer's view of a vesting link's parts (D1, #161). */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Decimal from 'decimal.js'
import { PeopleList } from '@/app/(sender)/campaigns/[id]/people-list'

const past = new Date('2026-01-01T00:00:00Z'), future = new Date('2099-01-01T00:00:00Z')
const tranche = (index: number, status: string, extra: Record<string, unknown> = {}) => ({
  index, amount: new Decimal('2.5'), unlockAt: null, expiresAt: future, status, claimTxHash: null, reclaimTxHash: null, ...extra })

describe('people list parts', () => {
  it('shows each part with what happened to it, linking claims and refunds', () => {
    const link = { id: 'l1', ephemeralPublicKey: 'G', status: 'CLAIMED', label: 'Ana', recipientPublicKey: null, reference: null, category: null,
      claimedBy: null, claimTxHash: null, claimedAt: null, claimMemoType: null, claimMemo: null, amount: new Decimal('10'), suspendedAt: null,
      tranches: [
        tranche(1, 'CLAIMED', { claimTxHash: 'a'.repeat(64) }),
        tranche(2, 'RECLAIMED', { expiresAt: past, reclaimTxHash: 'b'.repeat(64) }),
        tranche(3, 'ACTIVE', { unlockAt: future }),
        tranche(4, 'ACTIVE'),
      ] }
    const html = renderToStaticMarkup(createElement(PeopleList, {
      campaign: { id: 'c1', network: 'testnet', assetCode: 'USDC', claimPolicy: 'OPEN', suspendedAt: null, expiresAt: future, expired: false },
      links: [link as never],
    }))
    expect(html).toContain('data-testid="link-parts"')
    expect(html.match(/data-state="(\w+)"/g)).toEqual(['data-state="claimed"', 'data-state="returned"', 'data-state="locked"', 'data-state="unlocked"'])
    expect(html).toContain(`tx/${'a'.repeat(64)}`)
    expect(html).toContain(`tx/${'b'.repeat(64)}`)
    expect(html).toContain('Ready to claim')
  })
})
