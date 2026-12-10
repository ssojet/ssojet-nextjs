import { describe, expect, it } from 'vitest'
import { claimEquals, claimIncludes, toSessionResponse, toSessionUser } from '../src/claims.js'

const session = {
  user: {
    sub: 'u1',
    email: 'a@b.co',
    name: 'Ann',
    iss: 'https://t/',
    aud: 'c',
    exp: 1,
    iat: 1,
    nbf: 1,
    nonce: 'n',
    at_hash: 'h',
    c_hash: 'h',
    jti: 'j',
    access_token: 'LEAK',
    refresh_token: 'LEAK',
    id_token: 'LEAK',
    groups: ['admin'],
  },
  accessToken: 'AT',
  refreshToken: 'RT',
  idToken: 'IDT',
  expiresAt: 1730000000,
}

describe('toSessionResponse', () => {
  it('logged out has exactly isAuthenticated and user', () => {
    expect(toSessionResponse(null)).toEqual({ isAuthenticated: false, user: null })
  })

  it('logged in matches the shared contract and contains no tokens', () => {
    const body = toSessionResponse(session)
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'isAuthenticated', 'user'])
    expect(body).toMatchObject({
      isAuthenticated: true,
      expiresAt: 1730000000,
      user: { sub: 'u1', email: 'a@b.co', name: 'Ann', claims: { groups: ['admin'] } },
    })
    const text = JSON.stringify(body)
    for (const secret of ['AT', 'RT', 'IDT', 'LEAK']) expect(text).not.toContain(`"${secret}"`)
    expect(text).not.toMatch(/token/i)
  })
})

describe('toSessionUser', () => {
  it('drops protocol claims and returns null for missing or non-string email/name', () => {
    const u = toSessionUser({ sub: 's', email: 5, iss: 'x', custom: 1 })
    expect(u).toEqual({
      sub: 's',
      email: null,
      name: null,
      claims: { sub: 's', email: 5, custom: 1 },
    })
  })
})

describe('claimEquals', () => {
  it('compares strictly and fails for anonymous users', () => {
    expect(claimEquals({ sub: 'a', role: 'admin' }, 'role', 'admin')).toBe(true)
    expect(claimEquals({ sub: 'a', n: 1 }, 'n', '1')).toBe(false)
    expect(claimEquals(null, 'role', 'admin')).toBe(false)
  })
})

describe('claimIncludes', () => {
  it('handles arrays, space-separated strings, missing claims and anonymous users', () => {
    expect(claimIncludes({ sub: 'a', groups: ['x', 'y'] }, 'groups', 'x', 'y')).toBe(true)
    expect(claimIncludes({ sub: 'a', groups: ['x'] }, 'groups', 'x', 'y')).toBe(false)
    expect(claimIncludes({ sub: 'a', scope: 'openid email' }, 'scope', 'email')).toBe(true)
    expect(claimIncludes({ sub: 'a', groups: 5 }, 'groups', 'x')).toBe(false)
    expect(claimIncludes({ sub: 'a' }, 'groups', 'x')).toBe(false)
    expect(claimIncludes(null, 'groups', 'x')).toBe(false)
  })
})
