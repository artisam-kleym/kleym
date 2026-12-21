/** Backup key, Excel export, pasted recipients and prize carrying for the Send prizes flow. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'
vi.mock('client-only', () => ({}))
import { parseAssigned } from '@/lib/campaign/assigned'
import { BackupKeyUnsupported, phraseFromSecret } from '@/lib/campaign/backup-key'
import { buildLinksWorkbook, claimUrl } from '@/lib/campaign/csv'
import { isValidPhrase } from '@/lib/campaign/derive'
import { generateEphemeralKeys } from '@/lib/campaign/keygen'
import { carryAmounts } from '@/lib/campaign/prize-amounts'

describe('backup key', () => {
  it('gives the same valid 12 words for the same passkey secret, for ever', () => {
    const phrase = phraseFromSecret(new Uint8Array(32).fill(7))
    expect(isValidPhrase(phrase)).toBe(true)
    expect(phrase.split(' ')).toHaveLength(12)
    // Pinned: if this changes, every organizer loses access to their backup key.
    expect(phrase).toMatchInlineSnapshot(`"online dumb struggle panel swamp perfect express example muscle female vote dwarf"`)
    expect(phraseFromSecret(new Uint8Array(32).fill(8))).not.toBe(phrase)
  })
  it('refuses a result of the wrong size', () => {
    expect(() => phraseFromSecret(new Uint8Array(16))).toThrow(BackupKeyUnsupported)
  })
})

describe('Excel links file', () => {
  const rows = generateEphemeralKeys(3, ['Ana', '=HYPERLINK("x")', ''], [], [null, '2.5', null], { withCodes: true })
    .map((key) => ({ key, url: claimUrl('https://kleym.example', key.secret) }))

  it('opens as a real workbook with names as text and prizes as numbers', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'kleym-xlsx-')), 'links.xlsx')
    writeFileSync(file, buildLinksWorkbook(rows, { amount: '10', assetCode: 'USDC' }))
    expect(execFileSync('unzip', ['-t', file], { encoding: 'utf8' })).toContain('No errors detected')
    const sheet = execFileSync('unzip', ['-p', file, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' })
    expect(sheet.match(/<row>/g)).toHaveLength(4)
    expect(sheet).toContain('=HYPERLINK("x")</t>')
    expect(sheet).not.toContain('<f>')
    expect(sheet).toContain('<v>2.5</v>')
    expect(sheet).toContain('<v>10</v>')
    expect(sheet).toContain('Person 3')
    for (const { key, url } of rows) { expect(sheet).toContain(url); expect(sheet).toContain(key.code!) }
  })
  it('refuses a code campaign with a missing code, like the CSV', () => {
    const broken = rows.map((row, i) => (i === 1 ? { ...row, key: { ...row.key, code: null } } : row))
    expect(() => buildLinksWorkbook(broken, { amount: '10', assetCode: 'USDC' })).toThrow(/claim code/)
  })
})

describe('pasted recipients', () => {
  const wallet = Keypair.random().publicKey()
  it('accepts one per person and ignores trailing blank lines', () => {
    expect(parseAssigned('email', 'Ana@Example.com\nben@example.com\n\n', 2)).toEqual({ values: ['ana@example.com', 'ben@example.com'], error: null })
    expect(parseAssigned('wallet', wallet, 1).values).toEqual([wallet])
  })
  it.each([
    ['email', 'ana@example.com\n\nben@example.com', 2, 'Line 2 is empty'],
    ['email', 'ana@example.com\nben', 2, 'Line 2 is not a complete email address'],
    ['email', 'ana@example.com', 2, 'You have 2 people but 1 email.'],
    ['wallet', 'GABC', 1, 'Line 1 is not a Stellar wallet address'],
    ['wallet', Keypair.random().secret(), 1, 'Line 1 is a secret key'],
  ] as const)('refuses %s list with a clear line: %#', (kind, text, people, message) => {
    const result = parseAssigned(kind, text, people)
    expect(result.values).toEqual([])
    expect(result.error).toContain(message)
  })
  it('refuses the wallet that pays', () => {
    expect(parseAssigned('wallet', wallet, 1, wallet).error).toContain('pays for this campaign')
  })
})

describe('custom prizes follow the person', () => {
  it('through removal, reordering, correction and duplicates', () => {
    const names = ['Ana', 'Ben', 'Carla']
    const prizes = ['50', null, '5']
    expect(carryAmounts(names, ['Ben', 'Carla'], prizes)).toEqual([null, '5'])
    expect(carryAmounts(names, ['Carla', 'Ana', 'Ben'], prizes)).toEqual(['5', '50', null])
    expect(carryAmounts(names, ['Anna', 'Ben', 'Carla'], prizes)).toEqual(['50', null, '5'])
    expect(carryAmounts(['Ana', 'Ben'], ['Ben', 'Cara'], ['50', '20'])).toEqual(['20', null])
    expect(carryAmounts(['Ana', 'Ana'], ['Ana', 'Ana'], ['1', '2'])).toEqual(['1', '2'])
    expect(carryAmounts(names, ['Ana'], [])).toEqual([])
  })
})
