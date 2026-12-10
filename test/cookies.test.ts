import { describe, expect, it } from 'vitest'
import {
  appendCookies,
  applyToStore,
  parseCookieHeader,
  planSessionClear,
  planSessionWrite,
  planTransactionClear,
  planTransactionWrite,
  readSessionCookie,
  readTransactionCookie,
  serializeCookie,
  TX_MAX_AGE_SEC,
} from '../src/cookies.js'

describe('parseCookieHeader', () => {
  it('returns an empty jar for missing headers', () => {
    expect(parseCookieHeader(null)).toEqual({})
    expect(parseCookieHeader(undefined)).toEqual({})
    expect(parseCookieHeader('')).toEqual({})
  })

  it('parses pairs, trims, unquotes and decodes', () => {
    const jar = parseCookieHeader('a=1; b="two" ;c=%20x; =bad; noequals; d=%E0%A4%A')
    expect(jar.a).toBe('1')
    expect(jar.b).toBe('two')
    expect(jar.c).toBe(' x')
    expect(jar.d).toBe('%E0%A4%A') // malformed escape is kept verbatim
    expect(Object.keys(jar)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps the first occurrence of a duplicated name', () => {
    expect(parseCookieHeader('a=1; a=2').a).toBe('1')
  })
})

describe('reading', () => {
  it('prefers the single session cookie', () => {
    expect(readSessionCookie({ __ssojet_session: 'solo', '__ssojet_session.0': 'x' })).toBe('solo')
  })

  it('joins chunks in order and stops at the first gap', () => {
    const jar = {
      '__ssojet_session.0': 'aa',
      '__ssojet_session.1': 'bb',
      '__ssojet_session.3': 'zz',
    }
    expect(readSessionCookie(jar)).toBe('aabb')
  })

  it('returns undefined when there is no session', () => {
    expect(readSessionCookie({})).toBeUndefined()
    expect(readTransactionCookie({})).toBeUndefined()
    expect(readTransactionCookie({ __ssojet_tx: 't' })).toBe('t')
  })
})

describe('serializeCookie', () => {
  const [set] = planTransactionWrite('v', true)
  const [del] = planTransactionClear(false)

  it('sets HttpOnly, SameSite=Lax, Path=/, Max-Age and Secure', () => {
    const s = serializeCookie(set!)
    expect(s).toBe(
      `__ssojet_tx=v; Max-Age=${TX_MAX_AGE_SEC}; Path=/; HttpOnly; SameSite=Lax; Secure`,
    )
  })

  it('omits Secure on http and expires deleted cookies', () => {
    const s = serializeCookie(del!)
    expect(s).toContain('Max-Age=0')
    expect(s).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    expect(s).not.toContain('Secure')
    expect(s).toContain('HttpOnly')
    expect(s).toContain('SameSite=Lax')
  })

  it('percent-encodes values so they cannot break the header', () => {
    const [c] = planTransactionWrite('a;b=c, d\r\nSet-Cookie: x=1', true)
    const s = serializeCookie(c!)
    expect(s).not.toMatch(/[\r\n]/)
    expect(s.split(';')[0]).toBe('__ssojet_tx=a%3Bb%3Dc%2C%20d%0D%0ASet-Cookie%3A%20x%3D1')
  })

  it('appends one Set-Cookie header per operation', () => {
    const h = new Headers()
    appendCookies(h, [...planTransactionWrite('v', true), ...planTransactionClear(true)])
    expect(h.getSetCookie()).toHaveLength(2)
  })
})

describe('planSessionWrite', () => {
  const opts = { secure: true, ttlSec: 100 }

  it('writes one cookie and removes stale chunks that were sent', () => {
    const ops = planSessionWrite(
      'small',
      { '__ssojet_session.0': 'a', '__ssojet_session.1': 'b' },
      opts,
    )
    expect(ops.map((o) => [o.name, o.maxAge])).toEqual([
      ['__ssojet_session', 100],
      ['__ssojet_session.0', 0],
      ['__ssojet_session.1', 0],
    ])
  })

  it('chunks oversized values and deletes the single cookie and extra old chunks', () => {
    const big = 'x'.repeat(3800 * 2 + 10)
    const jar = {
      __ssojet_session: 'old',
      '__ssojet_session.0': 'a',
      '__ssojet_session.1': 'b',
      '__ssojet_session.2': 'c',
      '__ssojet_session.3': 'd',
    }
    const ops = planSessionWrite(big, jar, opts)
    const live = ops.filter((o) => o.maxAge > 0)
    expect(live.map((o) => o.name)).toEqual([
      '__ssojet_session.0',
      '__ssojet_session.1',
      '__ssojet_session.2',
    ])
    expect(live.map((o) => o.value).join('')).toBe(big)
    expect(ops.filter((o) => o.maxAge === 0).map((o) => o.name)).toEqual([
      '__ssojet_session',
      '__ssojet_session.3',
    ])
  })

  it('does not delete a single cookie that was never sent', () => {
    const ops = planSessionWrite('x'.repeat(4000), {}, opts)
    expect(ops.every((o) => o.maxAge > 0)).toBe(true)
  })

  it('every operation is HttpOnly, Lax, Path=/ and carries the Secure flag', () => {
    for (const o of planSessionWrite('x'.repeat(4000), {}, { secure: false, ttlSec: 1 })) {
      expect(o).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', secure: false })
    }
  })
})

describe('planSessionClear', () => {
  it('clears the single cookie and only the chunks that were sent', () => {
    const ops = planSessionClear(
      { '__ssojet_session.0': 'a', '__ssojet_session.2': 'b', other: 'z' },
      true,
    )
    expect(ops.map((o) => o.name)).toEqual([
      '__ssojet_session',
      '__ssojet_session.0',
      '__ssojet_session.2',
    ])
    expect(ops.every((o) => o.maxAge === 0 && o.value === '')).toBe(true)
  })
})

describe('applyToStore', () => {
  it('passes every option to the Next.js cookie store', () => {
    const calls: unknown[] = []
    applyToStore({ set: (o) => calls.push(o) }, planTransactionWrite('v', true))
    expect(calls).toEqual([
      {
        name: '__ssojet_tx',
        value: 'v',
        maxAge: TX_MAX_AGE_SEC,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: true,
      },
    ])
  })
})
