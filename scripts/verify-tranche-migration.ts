/**
 * `pnpm verify:tranche-migration` — the D1 tranche migration (#147) on an
 * isolated database. Real Postgres, no network.
 *
 * Builds a throwaway database from every migration BEFORE the tranche one,
 * writes a funded single-payout campaign the way the current app does, then
 * applies the tranche migration and checks that the link still resolves to
 * the same balance ID and amount, and that the database refuses schedules the
 * application refuses. Needs `psql`; the role in DATABASE_URL must be able to
 * create databases. The throwaway database is dropped at the end.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { applyEnvPlaceholders } from '../tests/env-placeholders'
import { personalOrg } from '../tests/fixtures/tenant'

const TRANCHE_MIGRATION = '20261221090000_claim_tranches'
const SCRATCH_DB = 'kleym_tranche_migration'

applyEnvPlaceholders()
const admin = process.env.DATABASE_URL!
const scratchUrl = new URL(admin)
scratchUrl.pathname = `/${SCRATCH_DB}`
const scratch = scratchUrl.toString()

let failures = 0
const check = (name: string, pass: boolean, detail = ''): void => {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${pass || !detail ? '' : ` — ${detail}`}`)
  if (!pass) failures += 1
}
const psql = (url: string, args: string[]) => {
  const result = spawnSync('psql', ['--quiet', '--set=ON_ERROR_STOP=1', url, ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`psql ${args.join(' ')} failed: ${result.stderr || result.error?.message}`)
}

const migrationsDir = join(process.cwd(), 'prisma/migrations')
const migrations = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
const before = migrations.filter((name) => name < TRANCHE_MIGRATION)

console.log(`\n1. Isolated database from the ${before.length} migrations before ${TRANCHE_MIGRATION}`)
psql(admin, ['--command', `DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`])
psql(admin, ['--command', `CREATE DATABASE ${SCRATCH_DB}`])
for (const name of before) psql(scratch, ['--file', join(migrationsDir, name, 'migration.sql')])
check('the tranche migration exists and is not yet applied', migrations.includes(TRANCHE_MIGRATION))

// The client reads DATABASE_URL lazily, so pointing it at the scratch database here is enough.
process.env.DATABASE_URL = scratch
const { prisma } = await import('../src/lib/db/client')
const { payoutSchedule } = await import('../src/lib/campaign/tranches')

try {
  console.log('\n2. A funded single-payout campaign, written on the old schema')
  const user = await prisma.user.create({ data: { username: `tranche-${randomUUID()}`, passwordHash: 'x', role: 'SENDER' }, select: { id: true } })
  const expiresAt = new Date('2027-03-01T00:00:00.000Z')
  const campaign = await prisma.campaign.create({
    data: {
      userId: user.id,
      organizationId: await personalOrg(prisma, user.id),
      name: 'verify-tranche-migration',
      network: 'testnet',
      senderPublicKey: Keypair.random().publicKey(),
      assetCode: 'USDC',
      assetIssuer: Keypair.random().publicKey(),
      amountPerLink: '12.5000000',
      linkCount: 1,
      expiresAt,
      status: 'ACTIVE',
    },
    select: { id: true },
  })
  const balanceId = `00000000${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`
  const link = await prisma.claimLink.create({
    data: { campaignId: campaign.id, ephemeralPublicKey: Keypair.random().publicKey(), amount: '12.5000000', status: 'ACTIVE', balanceId },
    select: { id: true, amount: true, balanceId: true, status: true },
  })
  const beforeSchedule = payoutSchedule(link, expiresAt)
  check('before: one payout on the link balance', beforeSchedule.length === 1 && beforeSchedule[0]!.balanceId === balanceId)

  console.log(`\n3. Apply ${TRANCHE_MIGRATION}`)
  psql(scratch, ['--file', join(migrationsDir, TRANCHE_MIGRATION, 'migration.sql')])
  check('migration applied', true)

  const after = await prisma.claimLink.findUniqueOrThrow({
    where: { id: link.id },
    select: { amount: true, balanceId: true, status: true, tranches: true },
  })
  const afterSchedule = payoutSchedule(after, expiresAt)
  check('after: the link has no tranche rows (nothing rewritten)', after.tranches.length === 0)
  check('after: same balance ID', afterSchedule.length === 1 && afterSchedule[0]!.balanceId === balanceId)
  check('after: same amount', afterSchedule[0]?.amount === beforeSchedule[0]!.amount && afterSchedule[0]?.amount === '12.5', `${afterSchedule[0]?.amount}`)
  check('after: same status', afterSchedule[0]?.status === 'ACTIVE')

  console.log('\n4. The database holds the schedule rules')
  const base = { linkId: link.id, amount: '5', expiresAt }
  const refused = async (data: Parameters<typeof prisma.claimTranche.create>[0]['data']) => {
    try {
      await prisma.claimTranche.create({ data })
      return false
    } catch {
      return true
    }
  }
  check('a valid tranche is stored', !(await refused({ ...base, index: 1, unlockAt: new Date('2027-01-01T00:00:00.000Z') })))
  check('a fifth tranche index is refused', await refused({ ...base, index: 5 }))
  check('a duplicate index is refused', await refused({ ...base, index: 1 }))
  check('a zero amount is refused', await refused({ ...base, index: 2, amount: '0' }))
  check('an unlock at expiry is refused', await refused({ ...base, index: 2, unlockAt: expiresAt }))
  await prisma.claimLink.delete({ where: { id: link.id } })
  check('tranches go with their link', (await prisma.claimTranche.count({ where: { linkId: link.id } })) === 0)
} finally {
  await prisma.$disconnect()
  psql(admin, ['--command', `DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`])
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll tranche migration checks passed')
process.exit(failures ? 1 : 0)
