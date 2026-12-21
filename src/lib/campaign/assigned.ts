/** One email or wallet address per line, line N for person N. */
import { StrKey } from '@stellar/stellar-sdk'
import { recipientEmail } from './email-recipients'

export function parseAssigned(kind: 'email' | 'wallet', input: string, people: number, fundingAccount = ''): { values: string[]; error: string | null } {
  const lines = input.split(/\r?\n/).map((line) => line.trim())
  while (lines.at(-1) === '') lines.pop()
  if (lines.length === 0) return { values: [], error: null }
  const values = kind === 'email' ? lines.map((line) => line.toLowerCase()) : lines
  for (const [index, value] of values.entries()) {
    const line = `Line ${index + 1}`
    // A blank line would shift every later address onto the wrong person.
    if (value === '') return { values: [], error: `${line} is empty. Remove it, or add the missing ${kind === 'email' ? 'email' : 'address'}.` }
    if (/S[A-Z2-7]{55}/i.test(value)) return { values: [], error: `${line} is a secret key. Remove it, and treat that key as compromised.` }
    if (kind === 'email' && !recipientEmail.safeParse(value).success) return { values: [], error: `${line} is not a complete email address.` }
    if (kind === 'wallet' && !StrKey.isValidEd25519PublicKey(value)) return { values: [], error: `${line} is not a Stellar wallet address. It starts with G and has 56 characters.` }
    if (kind === 'wallet' && value === fundingAccount) return { values: [], error: `${line} is the wallet that pays for this campaign.` }
  }
  if (values.length !== people) {
    return { values: [], error: `You have ${people} ${people === 1 ? 'person' : 'people'} but ${values.length} ${kind === 'email' ? (values.length === 1 ? 'email' : 'emails') : (values.length === 1 ? 'address' : 'addresses')}.` }
  }
  return { values, error: null }
}
