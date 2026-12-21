import { describe, expect, it } from 'vitest'
import { templatePatchSchema, templateSchema } from '@/lib/api/templates'

describe('editing a template', () => {
  // A default filled in here is a value the editor never sent: pausing a schedule erased it, and the people with it.
  it('changes only what was sent', () => {
    expect(templatePatchSchema.parse({ enabled: false })).toEqual({ enabled: false })
    expect(templatePatchSchema.parse({ cadence: null })).toEqual({ cadence: null })
    expect(templatePatchSchema.parse({})).toEqual({})
  })

  it('still refuses unknown and invalid fields', () => {
    expect(templatePatchSchema.safeParse({ organizationId: 'other' }).success).toBe(false)
    expect(templatePatchSchema.safeParse({ runHour: 24 }).success).toBe(false)
  })

  it('fills in defaults only when a template is made', () => {
    const terms = { network: 'testnet', senderPublicKey: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', assetCode: 'XLM', amountPerLink: '1', expiryDays: 7 }
    expect(templateSchema.parse({ name: 'x', terms })).toMatchObject({ recipientsCsv: '', cadence: null, runHour: 9, enabled: true })
  })
})
