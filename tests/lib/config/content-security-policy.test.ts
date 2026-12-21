import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { middleware } from '@/middleware'

const policy = (path: string) => middleware(new NextRequest(`https://kleym.test${path}`)).headers.get('content-security-policy')!

describe('the content security policy', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['production', 'test'])('allows no eval or inline code when NODE_ENV is %s', (mode) => {
    vi.stubEnv('NODE_ENV', mode)
    for (const path of ['/claim', '/login', '/dashboard']) expect(policy(path)).not.toMatch(/unsafe-/)
  })

  it('allows React’s debugging eval in development, and nothing else', () => {
    vi.stubEnv('NODE_ENV', 'development')
    expect(policy('/dashboard').match(/unsafe-[a-z-]+/g)).toEqual(['unsafe-eval'])
  })
})
