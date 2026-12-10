import { TokenError } from '@ssojet/server-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimEquals } from '../src/claims.js'
import { handleAuth } from '../src/handlers.js'
import { getAccessToken, getSession, getUser, requireUser, withAuth } from '../src/server.js'
import { cookieHeader, req, resetCaches, TEST_OPTIONS, testClient } from './helpers.js'
import { createMockIdp, ISSUER, type MockIdp } from './mock-idp.js'

/** In-memory stand-in for `await cookies()` from next/headers. */
const store = {
  jar: new Map<string, string>(),
  writes: [] as Array<Record<string, unknown>>,
  failWrites: false,
}

vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...store.jar].map(([name, value]) => ({ name, value })),
    set: (o: { name: string; value: string }) => {
      if (store.failWrites)
        throw new Error('Cookies can only be modified in a Server Action or Route Handler')
      store.writes.push(o)
      if (o.value === '') store.jar.delete(o.name)
      else store.jar.set(o.name, o.value)
    },
  }),
}))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { url })
  },
}))

let mock: MockIdp
let restore: () => void

beforeEach(async () => {
  resetCaches()
  store.jar.clear()
  store.writes = []
  store.failWrites = false
  mock = await createMockIdp()
  restore = mock.install()
  vi.useRealTimers()
})
afterEach(() => restore())

async function signIn(): Promise<void> {
  const { GET } = handleAuth(TEST_OPTIONS)
  const login = await GET(req('/auth/login?returnTo=%2Fx'))
  const loc = new URL(login.headers.get('location') as string)
  mock.idTokenOverrides = { nonce: loc.searchParams.get('nonce'), groups: ['admin'] }
  const cb = await GET(
    req(
      `/auth/callback?code=c&state=${loc.searchParams.get('state')}`,
      cookieHeader(login.headers.getSetCookie()),
    ),
  )
  for (const pair of cookieHeader(cb.headers.getSetCookie()).split('; ')) {
    const eq = pair.indexOf('=')
    store.jar.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
}

describe('getUser / getSession', () => {
  it('are null when signed out', async () => {
    expect(await getUser(TEST_OPTIONS)).toBeNull()
    expect(await getSession(TEST_OPTIONS)).toBeNull()
  })

  it('return the verified user and the full session when signed in', async () => {
    await signIn()
    const user = await getUser(TEST_OPTIONS)
    expect(user).toMatchObject({ sub: 'user-1', email: 'user@example.com', iss: ISSUER })
    const session = await getSession(TEST_OPTIONS)
    expect(session?.accessToken).toBe('at-1')
    expect(session?.refreshToken).toBe('rt-1')
  })

  it('treat a garbage cookie as signed out', async () => {
    store.jar.set('__ssojet_session', 'garbage')
    expect(await getUser(TEST_OPTIONS)).toBeNull()
  })

  it('treat a foreign-tenant session as signed out', async () => {
    store.jar.set(
      '__ssojet_session',
      await testClient().sealSession({
        user: { sub: 'u', iss: 'https://other.auth.ssojet.com/' },
        accessToken: 'a',
        idToken: 'i',
        expiresAt: 9999999999,
      }),
    )
    expect(await getUser(TEST_OPTIONS)).toBeNull()
  })

  it('treat an expired session as signed out', async () => {
    store.jar.set(
      '__ssojet_session',
      await testClient({ sessionTtlSec: -5 }).sealSession({
        user: { sub: 'u', iss: ISSUER },
        accessToken: 'a',
        idToken: 'i',
        expiresAt: 9999999999,
      }),
    )
    expect(await getUser(TEST_OPTIONS)).toBeNull()
  })

  it('use environment configuration when no options are given', async () => {
    const env = {
      SSOJET_DOMAIN: TEST_OPTIONS.domain,
      SSOJET_CLIENT_ID: TEST_OPTIONS.clientId,
      SSOJET_CLIENT_SECRET: TEST_OPTIONS.clientSecret,
      APP_BASE_URL: TEST_OPTIONS.appBaseUrl,
      SSOJET_SESSION_ENCRYPTION_KEY: TEST_OPTIONS.sessionSecrets?.[0],
    } as Record<string, string>
    Object.assign(process.env, env)
    try {
      await signIn()
      expect(await getUser()).toMatchObject({ sub: 'user-1' })
    } finally {
      for (const k of Object.keys(env)) delete process.env[k]
    }
  })
})

describe('requireUser', () => {
  it('returns the user when signed in', async () => {
    await signIn()
    expect(await requireUser(TEST_OPTIONS)).toMatchObject({ sub: 'user-1' })
  })

  it('redirects to /auth/login with an encoded returnTo when signed out', async () => {
    await expect(requireUser({ ...TEST_OPTIONS, returnTo: '/a b?x=1&y=2' })).rejects.toMatchObject({
      message: 'NEXT_REDIRECT',
      url: '/auth/login?returnTo=%2Fa%20b%3Fx%3D1%26y%3D2',
    })
  })

  it('defaults returnTo to "/"', async () => {
    await expect(requireUser(TEST_OPTIONS)).rejects.toMatchObject({
      url: '/auth/login?returnTo=%2F',
    })
  })

  it('combines with claimEquals / claimIncludes for authorization', async () => {
    await signIn()
    const user = await requireUser(TEST_OPTIONS)
    expect(claimEquals(user, 'sub', 'user-1')).toBe(true)
  })
})

describe('getAccessToken', () => {
  it('throws TokenError when signed out', async () => {
    await expect(getAccessToken(TEST_OPTIONS)).rejects.toBeInstanceOf(TokenError)
  })

  it('returns the current token without touching cookies while it is fresh', async () => {
    await signIn()
    expect(await getAccessToken(TEST_OPTIONS)).toBe('at-1')
    expect(store.writes).toEqual([])
  })

  async function expireAccessToken(): Promise<void> {
    const session = await getSession(TEST_OPTIONS)
    store.jar.clear()
    store.jar.set('__ssojet_session', await testClient().sealSession({ ...session!, expiresAt: 1 }))
  }

  it('refreshes an expired token and rewrites the session cookie', async () => {
    await signIn()
    await expireAccessToken()
    mock.tokenResponse = { ...mock.tokenResponse, access_token: 'at-2', refresh_token: 'rt-2' }
    expect(await getAccessToken(TEST_OPTIONS)).toBe('at-2')
    expect(store.writes).toHaveLength(1)
    expect(store.writes[0]).toMatchObject({
      name: '__ssojet_session',
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: true,
    })
    expect((await getSession(TEST_OPTIONS))?.refreshToken).toBe('rt-2')
  })

  it('throws instead of losing the rotated token when cookies are read-only (Server Component)', async () => {
    await signIn()
    await expireAccessToken()
    store.failWrites = true
    await expect(getAccessToken(TEST_OPTIONS)).rejects.toThrow(/Route Handler or Server Action/)
  })

  it('throws TokenError when expired and there is no refresh token', async () => {
    await signIn()
    const session = await getSession(TEST_OPTIONS)
    const { refreshToken: _r, ...noRefresh } = session!
    store.jar.clear()
    store.jar.set(
      '__ssojet_session',
      await testClient().sealSession({ ...noRefresh, expiresAt: 1 }),
    )
    await expect(getAccessToken(TEST_OPTIONS)).rejects.toThrow(/no refresh token/)
  })
})

describe('withAuth', () => {
  const calls: unknown[][] = []
  const ok = async (...args: [Request, unknown, { user: { sub: string } }]) => {
    calls.push(args)
    return Response.json({ sub: args[2].user.sub })
  }

  async function sessionHeader(): Promise<string> {
    const { GET } = handleAuth(TEST_OPTIONS)
    const login = await GET(req('/auth/login'))
    const loc = new URL(login.headers.get('location') as string)
    mock.idTokenOverrides = { nonce: loc.searchParams.get('nonce'), role: 'admin' }
    const cb = await GET(
      req(
        `/auth/callback?code=c&state=${loc.searchParams.get('state')}`,
        cookieHeader(login.headers.getSetCookie()),
      ),
    )
    return cookieHeader(cb.headers.getSetCookie())
  }

  beforeEach(() => {
    calls.length = 0
  })

  it('answers 401 JSON when signed out and never calls the handler', async () => {
    const res = await withAuth(ok, TEST_OPTIONS)(req('/api/me'), {})
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expect(calls).toHaveLength(0)
  })

  it('answers 401 for an invalid session cookie', async () => {
    const res = await withAuth(ok, TEST_OPTIONS)(req('/api/me', '__ssojet_session=junk'), {})
    expect(res.status).toBe(401)
  })

  it('calls the handler with request, context and auth when signed in', async () => {
    const cookie = await sessionHeader()
    const ctx = { params: Promise.resolve({}) }
    const res = await withAuth(ok, TEST_OPTIONS)(req('/api/me', cookie), ctx)
    expect(await res.json()).toEqual({ sub: 'user-1' })
    expect(calls[0]?.[1]).toBe(ctx)
  })

  it('answers 403 when authorize rejects, 200 when it accepts', async () => {
    const cookie = await sessionHeader()
    const deny = withAuth(ok, {
      ...TEST_OPTIONS,
      authorize: (u) => claimEquals(u, 'role', 'owner'),
    })
    const denied = await deny(req('/api/me', cookie), {})
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'forbidden' })
    expect(calls).toHaveLength(0)
    const allow = withAuth(ok, {
      ...TEST_OPTIONS,
      authorize: (u) => claimEquals(u, 'role', 'admin'),
    })
    expect((await allow(req('/api/me', cookie), {})).status).toBe(200)
  })

  it('works without options (environment configuration)', () => {
    expect(typeof withAuth(ok)).toBe('function')
  })
})
