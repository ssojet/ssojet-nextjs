import { ConfigError } from '@ssojet/server-js'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleAuth } from '../src/handlers.js'
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  parseTrustedOrigins,
  readLimitedBody,
  resetGetLogoutWarning,
} from '../src/logout.js'
import { ssojetProxy } from '../src/proxy.js'
import type { SSOJetOptions } from '../src/types.js'
import { APP, cookieHeader, req, resetCaches, TEST_OPTIONS } from './helpers.js'
import { createMockIdp, ISSUER, type MockIdp } from './mock-idp.js'

let mock: MockIdp
let restore: () => void
let warn: ReturnType<typeof vi.spyOn>

const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

beforeEach(async () => {
  resetCaches()
  mock = await createMockIdp()
  restore = mock.install()
  resetGetLogoutWarning()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  restore()
  warn.mockRestore()
})

async function completeLogin(options: SSOJetOptions = TEST_OPTIONS): Promise<string> {
  const { GET } = handleAuth(options)
  const login = await GET(req('/auth/login'))
  const loc = new URL(login.headers.get('location') as string)
  mock.idTokenOverrides = { nonce: loc.searchParams.get('nonce') }
  const cb = await GET(
    req(
      `/auth/callback?code=c&state=${loc.searchParams.get('state')}`,
      cookieHeader(login.headers.getSetCookie()),
    ),
  )
  return cookieHeader(cb.headers.getSetCookie())
}

function post(
  path: string,
  headers: Record<string, string>,
  cookie?: string,
  body?: BodyInit,
): Request {
  return req(path, cookie, { method: 'POST', headers, ...(body !== undefined ? { body } : {}) })
}

const cleared = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((c) => c.includes('Max-Age=0'))
    .map((c) => c.split('=')[0])

describe('isAllowedLogoutRequest without trusted origins', () => {
  it.each([
    [{ 'sec-fetch-site': 'same-origin' }, true],
    [{ 'sec-fetch-site': 'none' }, true],
    [{ 'sec-fetch-site': 'same-site' }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', origin: APP }, false],
    [{ origin: APP }, true],
    [{ origin: 'https://myapp.com:443' }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ origin: 'http://myapp.com' }, false],
    [{ origin: 'null' }, false],
    [{ origin: 'https://evil.com', referer: `${APP}/page` }, false],
    [{ referer: `${APP}/settings?x=1` }, true],
    [{ referer: 'https://evil.com/' }, false],
    [{ referer: 'not a url' }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(new Headers(headers), APP, new Set())).toBe(expected)
  })
})

const SPA = 'https://app.example.com'

describe('isAllowedLogoutRequest with trusted origins', () => {
  const trusted = new Set([SPA])
  it.each([
    [{ 'sec-fetch-site': 'cross-site', origin: SPA }, true],
    [{ 'sec-fetch-site': 'same-site', origin: SPA }, true],
    [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.com' }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': 'cross-site', referer: `${SPA}/page` }, false],
    [{ 'sec-fetch-site': 'cross-site', origin: 'null' }, false],
    [{ 'sec-fetch-site': 'same-origin' }, true],
    [{ origin: SPA }, true],
    [{ origin: APP }, true],
    [{ origin: 'https://evil.com' }, false],
    [{ origin: `${SPA}:8443` }, false],
    [{ referer: `${SPA}/settings` }, true],
    [{ referer: 'https://evil.com/' }, false],
    [{}, false],
  ])('%j -> %s', (headers, expected) => {
    expect(isAllowedLogoutRequest(new Headers(headers), APP, trusted)).toBe(expected)
  })
})

describe('parseTrustedOrigins', () => {
  it('accepts https origins and http on loopback hosts', () => {
    expect(
      parseTrustedOrigins([
        SPA,
        'https://app.example.com:8443',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://[::1]:3000',
      ]),
    ).toEqual(
      new Set([
        SPA,
        'https://app.example.com:8443',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://[::1]:3000',
      ]),
    )
    expect(parseTrustedOrigins(undefined)).toEqual(new Set())
    expect(parseTrustedOrigins([])).toEqual(new Set())
  })

  it.each([
    'https://app.example.com/',
    'https://app.example.com/path',
    'https://app.example.com?x=1',
    'https://user@app.example.com',
    'https://APP.example.com',
    'https://app.example.com:443',
    'http://app.example.com',
    'app.example.com',
    'not a url',
    '',
    '*',
  ])('rejects %j with a ConfigError naming the entry', (entry) => {
    expect(() => parseTrustedOrigins([SPA, entry])).toThrowError(ConfigError)
    expect(() => parseTrustedOrigins([entry])).toThrowError(`"${entry}" is not an origin`)
  })

  it('fails at handleAuth() time, before any request', () => {
    expect(() =>
      handleAuth({ ...TEST_OPTIONS, logout: { trustedOrigins: ['https://app.example.com/'] } }),
    ).toThrowError(ConfigError)
  })
})

describe('readLimitedBody', () => {
  function streamed(chunks: string[]): Request {
    const enc = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(enc.encode(c))
        controller.close()
      },
    })
    return new Request(APP, { method: 'POST', body, duplex: 'half' } as RequestInit)
  }

  it('reads a body under the limit', async () => {
    await expect(readLimitedBody(streamed(['ab', 'c']), 10)).resolves.toBe('abc')
  })

  it('returns an empty string when there is no body', async () => {
    await expect(readLimitedBody(new Request(APP, { method: 'POST' }), 10)).resolves.toBe('')
  })

  it('rejects a declared Content-Length over the limit without reading', async () => {
    const r = new Request(APP, { method: 'POST', headers: { 'content-length': '11' } })
    await expect(readLimitedBody(r, 10)).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  it('rejects a streamed (chunked) body once it passes the limit', async () => {
    await expect(readLimitedBody(streamed(['123456', '7890123']), 10)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    )
  })
})

describe('POST /auth/logout', () => {
  const { POST, GET } = handleAuth(TEST_OPTIONS)

  it.each([
    ['Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin' }],
    ['Sec-Fetch-Site: none', { 'sec-fetch-site': 'none' }],
    ['a same-origin Origin', { origin: APP }],
    ['a same-origin Referer', { referer: `${APP}/account` }],
  ])('logs out and redirects 303 with %s', async (_name, headers) => {
    const session = await completeLogin()
    const res = await POST(post('/auth/logout', headers, session))
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${APP}/`)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(cleared(res)).toEqual(['__ssojet_session', '__ssojet_tx'])
  })

  it.each([
    ['a cross-site Origin', { origin: 'https://evil.com' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { 'sec-fetch-site': 'same-site' }],
    ['Origin: null', { origin: 'null' }],
    ['a cross-site Referer', { referer: 'https://evil.com/page' }],
    ['no origin headers', {}],
  ])('refuses %s with 403 and leaves the session alone', async (_name, headers) => {
    const session = await completeLogin()
    const res = await POST(
      post('/auth/logout', { ...headers, ...FORM }, session, 'returnTo=%2Fbye'),
    )
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(res.headers.get('location')).toBeNull()
    expect(res.headers.getSetCookie()).toEqual([])
    const me = await GET(req('/auth/session', session))
    expect((await me.json()).isAuthenticated).toBe(true)
  })

  it('reads returnTo from a urlencoded form field', async () => {
    const res = await POST(
      post('/auth/logout', { origin: APP, ...FORM }, undefined, 'returnTo=%2Fgoodbye'),
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${APP}/goodbye`)
  })

  it('reads returnTo from the query string', async () => {
    const res = await POST(post('/auth/logout?returnTo=%2Fgoodbye', { origin: APP }))
    expect(res.headers.get('location')).toBe(`${APP}/goodbye`)
  })

  it('prefers the form field over the query string', async () => {
    const res = await POST(
      post(
        '/auth/logout?returnTo=%2Fquery',
        { origin: APP, ...FORM },
        undefined,
        'returnTo=%2Fform',
      ),
    )
    expect(res.headers.get('location')).toBe(`${APP}/form`)
  })

  it('accepts a trailing slash', async () => {
    const res = await POST(post('/auth/logout/', { origin: APP }))
    expect(res.status).toBe(303)
  })

  it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)'])(
    'collapses a hostile returnTo (%s) to /',
    async (returnTo) => {
      const form = await POST(
        post(
          '/auth/logout',
          { origin: APP, ...FORM },
          undefined,
          new URLSearchParams({ returnTo }).toString(),
        ),
      )
      expect(form.status).toBe(303)
      expect(form.headers.get('location')).toBe(`${APP}/`)
      const query = await POST(
        post(`/auth/logout?returnTo=${encodeURIComponent(returnTo)}`, { origin: APP }),
      )
      expect(query.headers.get('location')).toBe(`${APP}/`)
    },
  )

  it('ignores a repeated returnTo form field', async () => {
    const res = await POST(
      post('/auth/logout', { origin: APP, ...FORM }, undefined, 'returnTo=%2Fa&returnTo=%2Fb'),
    )
    expect(res.headers.get('location')).toBe(`${APP}/`)
  })

  it('accepts an empty body and a non-form body', async () => {
    expect((await POST(post('/auth/logout', { origin: APP }))).status).toBe(303)
    const json = await POST(
      post(
        '/auth/logout',
        { origin: APP, 'content-type': 'application/json' },
        undefined,
        JSON.stringify({ returnTo: '/ignored' }),
      ),
    )
    expect(json.status).toBe(303)
    expect(json.headers.get('location')).toBe(`${APP}/`)
  })

  it('refuses a form body over the size cap with 413', async () => {
    const session = await completeLogin()
    const res = await POST(
      post(
        '/auth/logout',
        { origin: APP, ...FORM },
        session,
        `returnTo=%2Fx&pad=${'a'.repeat(5000)}`,
      ),
    )
    expect(res.status).toBe(413)
    expect(res.headers.getSetCookie()).toEqual([])
  })

  it('redirects to the IdP end_session_endpoint when advertised', async () => {
    mock.supportsEndSession = true
    const session = await completeLogin()
    const res = await POST(
      post('/auth/logout', { origin: APP, ...FORM }, session, 'returnTo=%2Fbye'),
    )
    expect(res.status).toBe(303)
    const url = new URL(res.headers.get('location') as string)
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}oidc/logout`)
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/bye`)
    expect(url.searchParams.get('id_token_hint')).toBeTruthy()
  })

  it('is served when GET logout is disabled', async () => {
    const res = await handleAuth({ ...TEST_OPTIONS, logout: { allowGet: false } }).POST(
      post('/auth/logout', { origin: APP }),
    )
    expect(res.status).toBe(303)
  })

  it('does not print the GET deprecation warning', async () => {
    const options = { ...TEST_OPTIONS, logout: { warnOnGet: true } }
    await handleAuth(options).POST(post('/auth/logout', { origin: APP }))
    expect(warn).not.toHaveBeenCalled()
  })

  it('answers 405 Allow: GET on the other auth routes and 404 elsewhere', async () => {
    for (const p of ['/auth/login', '/auth/callback', '/auth/session']) {
      const res = await POST(post(p, { origin: APP }))
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toBe('GET')
    }
    expect((await POST(post('/auth/nope', { origin: APP }))).status).toBe(404)
  })

  it('passes through ssojetProxy without a session', async () => {
    const res = await ssojetProxy(TEST_OPTIONS)(
      new NextRequest(`${APP}/auth/logout`, { method: 'POST', headers: { origin: APP } }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })
})

describe('POST /auth/logout with trustedOrigins', () => {
  const options: SSOJetOptions = { ...TEST_OPTIONS, logout: { trustedOrigins: [SPA] } }
  const { POST, GET } = handleAuth(options)

  it.each([
    [
      'Sec-Fetch-Site: cross-site and a trusted Origin',
      { 'sec-fetch-site': 'cross-site', origin: SPA },
    ],
    [
      'Sec-Fetch-Site: same-site and a trusted Origin',
      { 'sec-fetch-site': 'same-site', origin: SPA },
    ],
    ['a trusted Origin alone', { origin: SPA }],
    ['a trusted Referer alone', { referer: `${SPA}/account` }],
    ['the app origin', { origin: APP }],
  ])('logs out and redirects 303 with %s', async (_name, headers) => {
    const session = await completeLogin(options)
    const res = await POST(
      post('/auth/logout', { ...headers, ...FORM }, session, 'returnTo=%2Fbye'),
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${APP}/bye`)
    expect(cleared(res)).toEqual(['__ssojet_session', '__ssojet_tx'])
  })

  it.each([
    ['an untrusted Origin', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.com' }],
    ['an untrusted Origin alone', { origin: 'https://evil.com' }],
    ['Sec-Fetch-Site: cross-site without Origin', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site without Origin', { 'sec-fetch-site': 'same-site' }],
    ['an untrusted Referer', { referer: 'https://evil.com/page' }],
    ['no origin headers', {}],
  ])('refuses %s with 403 and leaves the session alone', async (_name, headers) => {
    const session = await completeLogin(options)
    const res = await POST(post('/auth/logout', headers, session))
    expect(res.status).toBe(403)
    expect(res.headers.getSetCookie()).toEqual([])
    const me = await GET(req('/auth/session', session))
    expect((await me.json()).isAuthenticated).toBe(true)
  })

  it('does not change the cached client', async () => {
    const { getClient } = await import('../src/config.js')
    expect(getClient(options)).toBe(getClient(TEST_OPTIONS))
  })
})

describe('GET /auth/logout', () => {
  it('backward compatibility: still logs out by default', async () => {
    const session = await completeLogin()
    const res = await handleAuth(TEST_OPTIONS).GET(req('/auth/logout?returnTo=%2Fbye', session))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${APP}/bye`)
    expect(cleared(res)).toEqual(['__ssojet_session', '__ssojet_tx'])
  })

  it('answers 405 with Allow: POST when allowGet is false, leaving the session alone', async () => {
    const options = { ...TEST_OPTIONS, logout: { allowGet: false } }
    const session = await completeLogin(options)
    const res = await handleAuth(options).GET(req('/auth/logout', session))
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('POST')
    expect(res.headers.get('location')).toBeNull()
    expect(res.headers.getSetCookie()).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('prints nothing by default', async () => {
    const session = await completeLogin()
    const res = await handleAuth(TEST_OPTIONS).GET(req('/auth/logout', session))
    expect(res.status).toBe(302)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once per process with warnOnGet: true, with no user data', async () => {
    const options = { ...TEST_OPTIONS, logout: { warnOnGet: true } }
    const session = await completeLogin()
    const { GET } = handleAuth(options)
    await GET(req('/auth/logout?returnTo=%2Fsecret-path', session))
    await GET(req('/auth/logout'))
    await handleAuth(options).GET(req('/auth/logout'))
    expect(warn).toHaveBeenCalledTimes(1)
    const message = String(warn.mock.calls[0]?.[0])
    expect(message).toContain('deprecated')
    expect(message).toContain('allowGet: false')
    expect(message).not.toContain('secret-path')
    expect(message).not.toContain('__ssojet_session')
  })

  it('stays silent with warnOnGet: false', async () => {
    const res = await handleAuth({ ...TEST_OPTIONS, logout: { warnOnGet: false } }).GET(
      req('/auth/logout'),
    )
    expect(res.status).toBe(302)
    expect(warn).not.toHaveBeenCalled()
  })
})
