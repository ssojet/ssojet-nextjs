import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claimEquals } from '../src/claims.js'
import { handleAuth } from '../src/handlers.js'
import { ssojetProxy } from '../src/proxy.js'
import { APP, cookieHeader, req, resetCaches, TEST_OPTIONS, testClient } from './helpers.js'
import { createMockIdp, ISSUER, type MockIdp } from './mock-idp.js'

let mock: MockIdp
let restore: () => void

beforeEach(async () => {
  resetCaches()
  mock = await createMockIdp()
  restore = mock.install()
})
afterEach(() => restore())

function nreq(path: string, headers: Record<string, string> = {}, method = 'GET'): NextRequest {
  return new NextRequest(`${APP}${path}`, { method, headers })
}

async function sessionCookie(): Promise<string> {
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

const passes = (r: Response) => r.headers.get('x-middleware-next') === '1'

describe('ssojetProxy', () => {
  const proxy = ssojetProxy(TEST_OPTIONS)

  it('redirects signed-out browsers to /auth/login with returnTo (path + query)', async () => {
    const res = await proxy(nreq('/dashboard/team?tab=2', { accept: 'text/html' }))
    expect(res.status).toBe(302)
    const to = new URL(res.headers.get('location') as string)
    expect(to.origin).toBe(APP)
    expect(to.pathname).toBe('/auth/login')
    expect(to.searchParams.get('returnTo')).toBe('/dashboard/team?tab=2')
  })

  it('redirects Next.js client navigations (RSC accept header) too', async () => {
    const res = await proxy(nreq('/dashboard', { accept: 'text/x-component' }))
    expect(res.status).toBe(302)
  })

  it('answers 401 JSON to JSON clients and to non-GET requests', async () => {
    const json = await proxy(nreq('/api/data', { accept: 'application/json' }))
    expect(json.status).toBe(401)
    expect(await json.json()).toEqual({ error: 'unauthorized' })
    expect((await proxy(nreq('/api/data', { accept: 'text/html' }, 'POST'))).status).toBe(401)
  })

  it('lets a browser through that accepts both json and html (redirects, not 401)', async () => {
    const res = await proxy(nreq('/x', { accept: 'application/json, text/html' }))
    expect(res.status).toBe(302)
  })

  it('lets the four /auth/* routes through without a session', async () => {
    for (const p of ['/auth/login', '/auth/callback', '/auth/logout', '/auth/session']) {
      expect(passes(await proxy(nreq(p)))).toBe(true)
    }
  })

  it('does not treat other /auth/* paths as public', async () => {
    expect((await proxy(nreq('/auth/admin', { accept: 'text/html' }))).status).toBe(302)
  })

  it('lets a valid session through', async () => {
    const cookie = await sessionCookie()
    expect(passes(await proxy(nreq('/dashboard', { cookie })))).toBe(true)
  })

  it.each([
    ['garbage', '__ssojet_session=junk'],
    ['empty', ''],
  ])('treats a %s session cookie as signed out', async (_n, cookie) => {
    expect((await proxy(nreq('/dashboard', { cookie, accept: 'text/html' }))).status).toBe(302)
  })

  it('treats an expired session as signed out', async () => {
    const sealed = await testClient({ sessionTtlSec: -5 }).sealSession({
      user: { sub: 'u', iss: ISSUER },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 9999999999,
    })
    const res = await proxy(
      nreq('/d', { cookie: `__ssojet_session=${sealed}`, accept: 'text/html' }),
    )
    expect(res.status).toBe(302)
  })

  it('treats a foreign-tenant session as signed out', async () => {
    const sealed = await testClient().sealSession({
      user: { sub: 'u', iss: 'https://other.auth.ssojet.com/' },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 9999999999,
    })
    const res = await proxy(
      nreq('/d', { cookie: `__ssojet_session=${sealed}`, accept: 'text/html' }),
    )
    expect(res.status).toBe(302)
  })

  it('build the login redirect from appBaseUrl, not from the request Host header', async () => {
    const res = await proxy(
      new NextRequest('http://internal-host:3000/dash', {
        headers: { accept: 'text/html', host: 'evil.test' },
      }),
    )
    expect(new URL(res.headers.get('location') as string).origin).toBe(APP)
  })

  it('open redirect: a crafted path cannot make returnTo leave the site', async () => {
    const res = await proxy(nreq('//evil.test/x', { accept: 'text/html' }))
    const returnTo = new URL(res.headers.get('location') as string).searchParams.get('returnTo')
    // Whatever the proxy forwards, server-js collapses it to "/" at login.
    const { GET } = handleAuth(TEST_OPTIONS)
    const login = await GET(req(`/auth/login?returnTo=${encodeURIComponent(returnTo ?? '')}`))
    const loc = new URL(login.headers.get('location') as string)
    mock.idTokenOverrides = { nonce: loc.searchParams.get('nonce') }
    const cb = await GET(
      req(
        `/auth/callback?code=c&state=${loc.searchParams.get('state')}`,
        cookieHeader(login.headers.getSetCookie()),
      ),
    )
    expect(new URL(cb.headers.get('location') as string).origin).toBe(APP)
  })
})

describe('publicPaths', () => {
  const proxy = ssojetProxy({
    ...TEST_OPTIONS,
    publicPaths: ['/', '/pricing', '/docs/', /^\/blog\/\d+$/],
  })

  it('matches exact paths, their children and regexes; everything else stays protected', async () => {
    for (const p of ['/', '/pricing', '/pricing/team', '/docs', '/docs/a/b', '/blog/42']) {
      expect(passes(await proxy(nreq(p)))).toBe(true)
    }
    for (const p of ['/pricing-secret', '/docsx', '/blog/abc', '/dashboard']) {
      expect((await proxy(nreq(p, { accept: 'text/html' }))).status).toBe(302)
    }
  })

  it('"/" is only the root, not a wildcard', async () => {
    expect((await proxy(nreq('/anything', { accept: 'text/html' }))).status).toBe(302)
  })
})

describe('authorize', () => {
  it('answers 403 JSON for signed-in users that fail the check, passes the others', async () => {
    const cookie = await sessionCookie()
    const owner = ssojetProxy({
      ...TEST_OPTIONS,
      authorize: (u) => claimEquals(u, 'role', 'owner'),
    })
    const denied = await owner(nreq('/admin', { cookie }))
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'forbidden' })
    const admin = ssojetProxy({
      ...TEST_OPTIONS,
      authorize: (u) => claimEquals(u, 'role', 'admin'),
    })
    expect(passes(await admin(nreq('/admin', { cookie })))).toBe(true)
  })

  it('still redirects signed-out users before authorize runs', async () => {
    let called = false
    const p = ssojetProxy({
      ...TEST_OPTIONS,
      authorize: () => {
        called = true
        return true
      },
    })
    expect((await p(nreq('/admin', { accept: 'text/html' }))).status).toBe(302)
    expect(called).toBe(false)
  })
})

describe('defaults', () => {
  it('works with no options object (environment configuration, fail closed)', async () => {
    const env = {
      SSOJET_DOMAIN: TEST_OPTIONS.domain,
      SSOJET_CLIENT_ID: TEST_OPTIONS.clientId,
      SSOJET_CLIENT_SECRET: TEST_OPTIONS.clientSecret,
      APP_BASE_URL: TEST_OPTIONS.appBaseUrl,
      SSOJET_SESSION_ENCRYPTION_KEY: TEST_OPTIONS.sessionSecrets?.[0],
    } as Record<string, string>
    Object.assign(process.env, env)
    try {
      const res = await ssojetProxy()(nreq('/', { accept: 'text/html' }))
      expect(res.status).toBe(302)
    } finally {
      for (const k of Object.keys(env)) delete process.env[k]
    }
  })
})
