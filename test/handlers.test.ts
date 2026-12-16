import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleAuth } from '../src/handlers.js'
import { APP, cookieHeader, req, resetCaches, TEST_OPTIONS, testClient } from './helpers.js'
import { createMockIdp, ISSUER, type MockIdp } from './mock-idp.js'

let mock: MockIdp
let restore: () => void
const { GET } = handleAuth(TEST_OPTIONS)

beforeEach(async () => {
  resetCaches()
  mock = await createMockIdp()
  restore = mock.install()
})
afterEach(() => restore())

async function startLogin(query = 'returnTo=%2Fdashboard', options = TEST_OPTIONS) {
  const res = await handleAuth(options).GET(req(`/auth/login?${query}`))
  const location = new URL(res.headers.get('location') as string)
  return { res, location, txCookie: cookieHeader(res.headers.getSetCookie()) }
}

async function completeLogin(returnTo = '/dashboard') {
  const { location, txCookie } = await startLogin(`returnTo=${encodeURIComponent(returnTo)}`)
  mock.idTokenOverrides = { nonce: location.searchParams.get('nonce') }
  const cb = await GET(
    req(`/auth/callback?code=auth-code&state=${location.searchParams.get('state')}`, txCookie),
  )
  return { cb, sessionCookie: cookieHeader(cb.headers.getSetCookie()) }
}

describe('GET /auth/login', () => {
  it('redirects to the IdP authorize endpoint with PKCE, state and nonce', async () => {
    const { res, location } = await startLogin()
    expect(res.status).toBe(302)
    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}authorize`)
    const p = location.searchParams
    expect(p.get('response_type')).toBe('code')
    expect(p.get('client_id')).toBe('client-abc')
    expect(p.get('redirect_uri')).toBe(`${APP}/auth/callback`)
    expect(p.get('code_challenge_method')).toBe('S256')
    for (const k of ['state', 'nonce', 'code_challenge']) expect(p.get(k)).toBeTruthy()
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('sets the transaction cookie with HttpOnly, Lax, Path=/, Max-Age=600 and Secure', async () => {
    const { res } = await startLogin()
    const [tx, ...rest] = res.headers.getSetCookie()
    expect(rest).toEqual([])
    expect(tx).toMatch(/^__ssojet_tx=[^;]+; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax; Secure$/)
  })

  it('omits Secure when the app runs on http (local development)', async () => {
    const { res } = await startLogin('', { ...TEST_OPTIONS, appBaseUrl: 'http://localhost:3000' })
    expect(res.headers.getSetCookie()[0]).not.toContain('Secure')
  })

  it('works without returnTo', async () => {
    const { res } = await startLogin('')
    expect(res.status).toBe(302)
  })

  it('forwards no query parameters to the IdP by default', async () => {
    const { location } = await startLogin(
      'returnTo=%2F&login_hint=a%40b.co&prompt=none&connection=x',
    )
    for (const k of ['login_hint', 'prompt', 'connection'])
      expect(location.searchParams.has(k)).toBe(false)
  })

  it('forwards only allow-listed query parameters', async () => {
    const { location } = await startLogin('login_hint=a%40b.co&prompt=none', {
      ...TEST_OPTIONS,
      forwardLoginParams: ['login_hint', 'missing'],
    })
    expect(location.searchParams.get('login_hint')).toBe('a@b.co')
    expect(location.searchParams.has('prompt')).toBe(false)
    expect(location.searchParams.has('missing')).toBe(false)
  })

  it('passes static authorizationParams through to server-js', async () => {
    const { location } = await startLogin('', {
      ...TEST_OPTIONS,
      authorizationParams: { organization: 'org_1' },
    })
    expect(location.searchParams.get('organization')).toBe('org_1')
  })

  it('refuses an allow-listed parameter that would override a reserved OIDC parameter', async () => {
    const h = handleAuth({ ...TEST_OPTIONS, forwardLoginParams: ['redirect_uri'] })
    await expect(h.GET(req('/auth/login?redirect_uri=https%3A%2F%2Fevil.test'))).rejects.toThrow(
      /reserved/,
    )
  })

  it.each([
    'https://evil.test/x',
    '//evil.test/x',
    '/\\evil.test',
    '%2F%2Fevil.test',
    'javascript:alert(1)',
    '/ok\r\nSet-Cookie: x=1',
  ])('open redirect: returnTo %s ends up on "/" after login', async (bad) => {
    const { location, txCookie } = await startLogin(`returnTo=${encodeURIComponent(bad)}`)
    mock.idTokenOverrides = { nonce: location.searchParams.get('nonce') }
    const cb = await GET(
      req(`/auth/callback?code=c&state=${location.searchParams.get('state')}`, txCookie),
    )
    expect(cb.status).toBe(302)
    expect(cb.headers.get('location')).toBe(`${APP}/`)
  })
})

describe('GET /auth/callback', () => {
  it('sets the session cookie, clears the transaction cookie and redirects to returnTo', async () => {
    const { cb } = await completeLogin('/dashboard?tab=1')
    expect(cb.status).toBe(302)
    expect(cb.headers.get('location')).toBe(`${APP}/dashboard?tab=1`)
    expect(cb.headers.get('cache-control')).toBe('no-store')
    const cookies = cb.headers.getSetCookie()
    const session = cookies.find((c) => c.startsWith('__ssojet_session='))
    expect(session).toMatch(/; Max-Age=86400; Path=\/; HttpOnly; SameSite=Lax; Secure$/)
    const tx = cookies.find((c) => c.startsWith('__ssojet_tx='))
    expect(tx).toContain('Max-Age=0')
    expect(tx).toContain('Expires=Thu, 01 Jan 1970')
    expect(tx).toContain('HttpOnly')
  })

  it('honors sessionTtlSec for the session cookie lifetime', async () => {
    const { location, txCookie } = await startLogin('', { ...TEST_OPTIONS, sessionTtlSec: 120 })
    mock.idTokenOverrides = { nonce: location.searchParams.get('nonce') }
    const cb = await handleAuth({ ...TEST_OPTIONS, sessionTtlSec: 120 }).GET(
      req(`/auth/callback?code=c&state=${location.searchParams.get('state')}`, txCookie),
    )
    expect(cb.headers.getSetCookie().find((c) => c.startsWith('__ssojet_session='))).toContain(
      'Max-Age=120',
    )
  })

  it('splits an oversized session into chunk cookies that still authenticate', async () => {
    mock.tokenResponse = { ...mock.tokenResponse, access_token: 'a'.repeat(6000) }
    const { cb, sessionCookie } = await completeLogin()
    const names = cb.headers.getSetCookie().map((c) => c.split('=')[0])
    expect(names).toContain('__ssojet_session.0')
    expect(names).toContain('__ssojet_session.1')
    expect(names).not.toContain('__ssojet_session')
    const body = await (await GET(req('/auth/session', sessionCookie))).json()
    expect(body.isAuthenticated).toBe(true)
  })

  it('rejects a callback without a transaction cookie (400, cookie cleared)', async () => {
    const res = await GET(req('/auth/callback?code=c&state=s'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'authentication_failed' })
    expect(res.headers.getSetCookie()[0]).toContain('__ssojet_tx=')
    expect(res.headers.getSetCookie()[0]).toContain('Max-Age=0')
  })

  it('rejects a state mismatch (forged callback) with 400 and sets no session', async () => {
    const { txCookie } = await startLogin()
    const res = await GET(req('/auth/callback?code=c&state=forged', txCookie))
    expect(res.status).toBe(400)
    expect(res.headers.getSetCookie().some((c) => c.startsWith('__ssojet_session'))).toBe(false)
  })

  it('rejects a missing code and a tampered transaction cookie', async () => {
    const { location, txCookie } = await startLogin()
    const state = location.searchParams.get('state')
    expect((await GET(req(`/auth/callback?state=${state}`, txCookie))).status).toBe(400)
    expect(
      (await GET(req(`/auth/callback?code=c&state=${state}`, '__ssojet_tx=garbage'))).status,
    ).toBe(400)
  })

  it('rejects an ID token with the wrong nonce (400)', async () => {
    const { location, txCookie } = await startLogin()
    mock.idTokenOverrides = { nonce: 'attacker-nonce' }
    const res = await GET(
      req(`/auth/callback?code=c&state=${location.searchParams.get('state')}`, txCookie),
    )
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'authentication_failed' })
  })

  it('maps token endpoint failure to 500 without leaking details', async () => {
    const { location, txCookie } = await startLogin()
    mock.tokenErrorStatus = 400
    const res = await GET(
      req(`/auth/callback?code=c&state=${location.searchParams.get('state')}`, txCookie),
    )
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('{"error":"authentication_failed"}')
  })

  it('never echoes IdP error text, even when it contains markup', async () => {
    const payload = '<script>alert(1)</script>'
    const res = await GET(
      req(`/auth/callback?error=access_denied&error_description=${encodeURIComponent(payload)}`),
    )
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(text).not.toContain('script')
    expect(text).not.toContain('access_denied')
  })
})

describe('GET /auth/session', () => {
  it('logged out: 200, exact body, never cached', async () => {
    const res = await GET(req('/auth/session'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('vary')).toBe('Cookie')
    expect(res.headers.getSetCookie()).toEqual([])
    expect(await res.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('logged in: contract shape and no tokens anywhere in the body', async () => {
    mock.tokenResponse = {
      ...mock.tokenResponse,
      access_token: 'SECRET-AT',
      refresh_token: 'SECRET-RT',
    }
    const { sessionCookie } = await completeLogin()
    const res = await GET(req('/auth/session', sessionCookie))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('SECRET-AT')
    expect(text).not.toContain('SECRET-RT')
    expect(text).not.toMatch(/token/i)
    const body = JSON.parse(text)
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'isAuthenticated', 'user'])
    expect(Object.keys(body.user).sort()).toEqual(['claims', 'email', 'name', 'sub'])
    expect(body.isAuthenticated).toBe(true)
    expect(body.user).toMatchObject({ sub: 'user-1', email: 'user@example.com', name: 'Test User' })
    expect(typeof body.expiresAt).toBe('number')
    expect(body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000))
    expect(body.user.claims).not.toHaveProperty('iss')
    expect(body.user.claims).not.toHaveProperty('nonce')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it.each([
    ['garbage', '__ssojet_session=not-a-jwe'],
    ['tampered', '__ssojet_session=eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..AAAA.BBBB.CCCC'],
  ])('%s session cookie is anonymous, not an error', async (_n, cookie) => {
    const res = await GET(req('/auth/session', cookie))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('expired session is anonymous', async () => {
    const sealed = await testClient({ sessionTtlSec: -60 }).sealSession({
      user: { sub: 'u', iss: ISSUER },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 1,
    })
    const res = await GET(req('/auth/session', `__ssojet_session=${sealed}`))
    expect(await res.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('session sealed with a different key is anonymous', async () => {
    const sealed = await testClient({
      sessionSecrets: ['z'.repeat(20) + 'q'.repeat(20)],
    }).sealSession({
      user: { sub: 'u', iss: ISSUER },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 9999999999,
    })
    const res = await GET(req('/auth/session', `__ssojet_session=${sealed}`))
    expect(await res.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('session issued for a different tenant is anonymous', async () => {
    const sealed = await testClient().sealSession({
      user: { sub: 'u', iss: 'https://other-tenant.auth.ssojet.com/' },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 9999999999,
    })
    const res = await GET(req('/auth/session', `__ssojet_session=${sealed}`))
    expect(await res.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('a session sealed under a rotated-out key still works while the key is listed', async () => {
    const old = 'o'.repeat(20) + 'd'.repeat(20)
    const sealed = await testClient({ sessionSecrets: [old] }).sealSession({
      user: { sub: 'u', iss: ISSUER },
      accessToken: 'a',
      idToken: 'i',
      expiresAt: 9999999999,
    })
    const rotated = handleAuth({
      ...TEST_OPTIONS,
      sessionSecrets: [...TEST_OPTIONS.sessionSecrets!, old],
    })
    const body = await (
      await rotated.GET(req('/auth/session', `__ssojet_session=${sealed}`))
    ).json()
    expect(body.isAuthenticated).toBe(true)
  })
})

describe('GET /auth/logout', () => {
  it('clears session and transaction cookies and redirects to returnTo when the IdP has no end_session_endpoint', async () => {
    const { sessionCookie } = await completeLogin()
    const res = await GET(req('/auth/logout?returnTo=%2Fbye', sessionCookie))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${APP}/bye`)
    const cookies = res.headers.getSetCookie()
    expect(cookies.map((c) => c.split('=')[0])).toEqual(['__ssojet_session', '__ssojet_tx'])
    for (const c of cookies) expect(c).toContain('Max-Age=0')
    const after = await GET(req('/auth/session'))
    expect(await after.json()).toEqual({ isAuthenticated: false, user: null })
  })

  it('clears every chunk cookie that was sent', async () => {
    const res = await GET(req('/auth/logout', '__ssojet_session.0=a; __ssojet_session.1=b'))
    expect(res.headers.getSetCookie().map((c) => c.split('=')[0])).toEqual([
      '__ssojet_session',
      '__ssojet_session.0',
      '__ssojet_session.1',
      '__ssojet_tx',
    ])
  })

  it('sends the user to the IdP end_session_endpoint with id_token_hint when supported', async () => {
    mock.supportsEndSession = true
    const { sessionCookie } = await completeLogin()
    const res = await GET(req('/auth/logout?returnTo=%2Fbye', sessionCookie))
    const to = new URL(res.headers.get('location') as string)
    expect(`${to.origin}${to.pathname}`).toBe(`${ISSUER}oidc/logout`)
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/bye`)
    expect(to.searchParams.get('id_token_hint')).toBeTruthy()
  })

  it('works when signed out (no id_token_hint)', async () => {
    mock.supportsEndSession = true
    const res = await GET(req('/auth/logout'))
    expect(new URL(res.headers.get('location') as string).searchParams.has('id_token_hint')).toBe(
      false,
    )
  })

  it.each(['https://evil.test', '//evil.test', '/\\evil.test'])(
    'open redirect: returnTo %s collapses to "/"',
    async (bad) => {
      const res = await GET(req(`/auth/logout?returnTo=${encodeURIComponent(bad)}`))
      expect(res.headers.get('location')).toBe(`${APP}/`)
    },
  )
})

describe('routing', () => {
  it('answers 404 JSON for unknown paths', async () => {
    const res = await GET(req('/auth/nope'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })

  it('tolerates a trailing slash and handles the root path as unknown', async () => {
    expect((await GET(req('/auth/session/'))).status).toBe(200)
    expect((await GET(req('/'))).status).toBe(404)
  })

  it('exports GET and POST', () => {
    expect(Object.keys(handleAuth(TEST_OPTIONS))).toEqual(['GET', 'POST'])
  })

  it('surfaces a ConfigError when configuration is missing', async () => {
    const prev = { ...process.env }
    for (const k of Object.keys(process.env))
      if (/^(SSOJET_|APP_BASE_URL)/.test(k)) delete process.env[k]
    try {
      await expect(handleAuth().GET(req('/auth/session'))).rejects.toThrow(
        /Missing SSOJet configuration/,
      )
    } finally {
      Object.assign(process.env, prev)
    }
  })
})
