import { chunkValue, joinChunks } from '@ssojet/server-js'

export const SESSION_COOKIE = '__ssojet_session'
export const TX_COOKIE = '__ssojet_tx'
export const TX_MAX_AGE_SEC = 600

/** A cookie write or delete (`maxAge: 0`), independent of how it is applied. */
export interface CookieOp {
  name: string
  value: string
  maxAge: number
  httpOnly: true
  sameSite: 'lax'
  path: '/'
  secure: boolean
}

export type CookieJar = Record<string, string>

const CHUNK_RE = /^__ssojet_session\.(\d+)$/

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Parses a `Cookie` request header. The first occurrence of a name wins. */
export function parseCookieHeader(header: string | null | undefined): CookieJar {
  const jar: CookieJar = {}
  if (!header) return jar
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    const name = part.slice(0, eq).trim()
    if (name === '' || name in jar) continue
    let value = part.slice(eq + 1).trim()
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1)
    }
    jar[name] = safeDecode(value)
  }
  return jar
}

/** Joins a (possibly chunked) session cookie back into one sealed value. */
export function readSessionCookie(jar: CookieJar): string | undefined {
  const solo = jar[SESSION_COOKIE]
  if (solo !== undefined) return solo
  const chunks: string[] = []
  for (let i = 0; ; i++) {
    const part = jar[`${SESSION_COOKIE}.${i}`]
    if (part === undefined) break
    chunks.push(part)
  }
  return chunks.length > 0 ? joinChunks(chunks) : undefined
}

export function readTransactionCookie(jar: CookieJar): string | undefined {
  return jar[TX_COOKIE]
}

function op(name: string, value: string, maxAge: number, secure: boolean): CookieOp {
  return { name, value, maxAge, httpOnly: true, sameSite: 'lax', path: '/', secure }
}

function del(name: string, secure: boolean): CookieOp {
  return op(name, '', 0, secure)
}

function presentChunkIndices(jar: CookieJar): number[] {
  const out: number[] = []
  for (const name of Object.keys(jar)) {
    const m = CHUNK_RE.exec(name)
    if (m?.[1] !== undefined) out.push(Number(m[1]))
  }
  return out
}

/**
 * Cookie operations that store a sealed session. Oversized values are split
 * into `__ssojet_session.N` chunks. Stale cookies from a previous layout are
 * deleted, but only the ones the browser actually sent.
 */
export function planSessionWrite(
  sealed: string,
  jar: CookieJar,
  opts: { secure: boolean; ttlSec: number },
): CookieOp[] {
  const chunks = chunkValue(sealed)
  const present = presentChunkIndices(jar)
  const ops: CookieOp[] = []
  if (chunks.length === 1) {
    ops.push(op(SESSION_COOKIE, sealed, opts.ttlSec, opts.secure))
    for (const i of present) ops.push(del(`${SESSION_COOKIE}.${i}`, opts.secure))
    return ops
  }
  if (jar[SESSION_COOKIE] !== undefined) ops.push(del(SESSION_COOKIE, opts.secure))
  chunks.forEach((chunk, i) => {
    ops.push(op(`${SESSION_COOKIE}.${i}`, chunk, opts.ttlSec, opts.secure))
  })
  for (const i of present) {
    if (i >= chunks.length) ops.push(del(`${SESSION_COOKIE}.${i}`, opts.secure))
  }
  return ops
}

export function planSessionClear(jar: CookieJar, secure: boolean): CookieOp[] {
  return [
    del(SESSION_COOKIE, secure),
    ...presentChunkIndices(jar).map((i) => del(`${SESSION_COOKIE}.${i}`, secure)),
  ]
}

export function planTransactionWrite(sealed: string, secure: boolean): CookieOp[] {
  return [op(TX_COOKIE, sealed, TX_MAX_AGE_SEC, secure)]
}

export function planTransactionClear(secure: boolean): CookieOp[] {
  return [del(TX_COOKIE, secure)]
}

/** Serializes one operation to a `Set-Cookie` header value. */
export function serializeCookie(c: CookieOp): string {
  const parts = [
    `${c.name}=${encodeURIComponent(c.value)}`,
    `Max-Age=${c.maxAge}`,
    `Path=${c.path}`,
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (c.maxAge === 0) parts.splice(2, 0, 'Expires=Thu, 01 Jan 1970 00:00:00 GMT')
  if (c.secure) parts.push('Secure')
  return parts.join('; ')
}

export function appendCookies(headers: Headers, ops: CookieOp[]): void {
  for (const c of ops) headers.append('Set-Cookie', serializeCookie(c))
}

/** The slice of Next's cookie store (`await cookies()`) that we write to. */
export interface CookieWriter {
  set(options: {
    name: string
    value: string
    maxAge: number
    httpOnly: boolean
    sameSite: 'lax'
    path: string
    secure: boolean
  }): unknown
}

export function applyToStore(store: CookieWriter, ops: CookieOp[]): void {
  for (const { name, value, maxAge, httpOnly, sameSite, path, secure } of ops) {
    store.set({ name, value, maxAge, httpOnly, sameSite, path, secure })
  }
}
