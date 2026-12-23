import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** A layout check does not protect its page, so each page must check first, before any other await. */
const pages = (group: string) => {
  const root = join(process.cwd(), 'src/app', group)
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('page.tsx')).map((file) => join(root, file))
}
const body = (file: string) => readFileSync(file, 'utf8').split(/export default (?:async )?function/)[1] ?? ''

describe('signed-in pages check access themselves', () => {
  it.each(pages('(admin)'))('%s', (file) => {
    expect(/await (\w+)/.exec(body(file))?.[1]).toBe('requireAdminPage')
  })
  it.each(pages('(sender)'))('%s', (file) => {
    expect(body(file)).toContain('await pageScope()')
  })
})
