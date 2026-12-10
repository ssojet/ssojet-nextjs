import { CallbackError, type SessionData, type SSOJetClient } from '@ssojet/server-js'
import { toSessionResponse } from './claims.js'
import { getClient, isSecure } from './config.js'
import {
  appendCookies,
  type CookieJar,
  type CookieOp,
  parseCookieHeader,
  planSessionClear,
  planSessionWrite,
  planTransactionClear,
  planTransactionWrite,
  readSessionCookie,
  readTransactionCookie,
} from './cookies.js'
import type { SSOJetOptions } from './types.js'

export const LOGIN_PATH = '/auth/login'
export const CALLBACK_PATH = '/auth/callback'
export const LOGOUT_PATH = '/auth/logout'
export const SESSION_PATH = '/auth/session'

function respond(
  status: number,
  headers: Record<string, string>,
  cookies: CookieOp[] = [],
  body: BodyInit | null = null,
): Response {
  const h = new Headers({ 'Cache-Control': 'no-store', ...headers })
  appendCookies(h, cookies)
  return new Response(body, { status, headers: h })
}

function json(data: unknown, status: number, cookies: CookieOp[] = []): Response {
  return respond(
    status,
    { 'Content-Type': 'application/json', Vary: 'Cookie' },
    cookies,
    JSON.stringify(data),
  )
}

function redirect(location: string, cookies: CookieOp[]): Response {
  return respond(302, { Location: location }, cookies)
}

/** Validates the session cookie in a jar. Invalid, expired or foreign sessions are anonymous. */
export async function sessionFromJar(
  client: SSOJetClient,
  jar: CookieJar,
): Promise<SessionData | null> {
  const sealed = readSessionCookie(jar)
  if (!sealed) return null
  try {
    return await client.readSession(sealed)
  } catch {
    return null
  }
}

export function readValidSession(
  client: SSOJetClient,
  cookieHeader: string | null,
): Promise<SessionData | null> {
  return sessionFromJar(client, parseCookieHeader(cookieHeader))
}

async function login(client: SSOJetClient, url: URL, options: SSOJetOptions): Promise<Response> {
  const returnTo = url.searchParams.get('returnTo')
  const authorizationParams: Record<string, string> = {}
  for (const key of options.forwardLoginParams ?? []) {
    const value = url.searchParams.get(key)
    if (value !== null) authorizationParams[key] = value
  }
  const { authorizationUrl, transactionCookie } = await client.startLogin({
    ...(returnTo ? { returnTo } : {}),
    ...(Object.keys(authorizationParams).length > 0 ? { authorizationParams } : {}),
  })
  return redirect(authorizationUrl, planTransactionWrite(transactionCookie, isSecure(client)))
}

async function callback(client: SSOJetClient, request: Request, url: URL): Promise<Response> {
  const jar = parseCookieHeader(request.headers.get('cookie'))
  const secure = isSecure(client)
  const q = url.searchParams
  try {
    const { sessionCookie, returnTo } = await client.handleCallback({
      transactionCookie: readTransactionCookie(jar),
      ...optional('code', q.get('code')),
      ...optional('state', q.get('state')),
      ...optional('error', q.get('error')),
      ...optional('error_description', q.get('error_description')),
    })
    const cookies = [
      ...planSessionWrite(sessionCookie, jar, { secure, ttlSec: client.config.sessionTtlSec }),
      ...planTransactionClear(secure),
    ]
    return redirect(`${client.config.appBaseUrl}${returnTo}`, cookies)
  } catch (err) {
    // Never echo IdP-supplied text: error_description is attacker-controllable.
    const status = err instanceof CallbackError ? 400 : 500
    return json({ error: 'authentication_failed' }, status, planTransactionClear(secure))
  }
}

function optional<K extends string>(key: K, value: string | null): { [P in K]?: string } {
  return value === null ? {} : ({ [key]: value } as { [P in K]?: string })
}

async function logout(client: SSOJetClient, request: Request, url: URL): Promise<Response> {
  const jar = parseCookieHeader(request.headers.get('cookie'))
  const session = await sessionFromJar(client, jar)
  const returnTo = url.searchParams.get('returnTo')
  const { redirectTo } = await client.logout({
    ...(returnTo ? { returnTo } : {}),
    ...(session?.idToken ? { idToken: session.idToken } : {}),
  })
  const secure = isSecure(client)
  return redirect(redirectTo, [...planSessionClear(jar, secure), ...planTransactionClear(secure)])
}

async function session(client: SSOJetClient, request: Request): Promise<Response> {
  const current = await readValidSession(client, request.headers.get('cookie'))
  return json(toSessionResponse(current), 200)
}

/**
 * Route handler for the four `/auth/*` routes. Mount it once:
 *
 * ```ts
 * // app/auth/[...ssojet]/route.ts
 * import { handleAuth } from '@ssojet/nextjs'
 * export const { GET } = handleAuth()
 * ```
 */
export function handleAuth(options: SSOJetOptions = {}): {
  GET: (request: Request) => Promise<Response>
} {
  return {
    GET: async (request: Request): Promise<Response> => {
      const client = getClient(options)
      const url = new URL(request.url)
      const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname
      switch (path) {
        case LOGIN_PATH:
          return login(client, url, options)
        case CALLBACK_PATH:
          return callback(client, request, url)
        case LOGOUT_PATH:
          return logout(client, request, url)
        case SESSION_PATH:
          return session(client, request)
        default:
          return json({ error: 'not_found' }, 404)
      }
    },
  }
}
