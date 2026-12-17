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
import {
  BodyTooLargeError,
  isAllowedLogoutRequest,
  isFormContentType,
  MAX_LOGOUT_BODY_BYTES,
  parseTrustedOrigins,
  readLimitedBody,
  returnToFromForm,
  warnGetLogoutOnce,
} from './logout.js'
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

function redirect(location: string, cookies: CookieOp[], status: 302 | 303 = 302): Response {
  return respond(status, { Location: location }, cookies)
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

async function logout(
  client: SSOJetClient,
  request: Request,
  returnTo: string | null | undefined,
  status: 302 | 303,
): Promise<Response> {
  const jar = parseCookieHeader(request.headers.get('cookie'))
  const session = await sessionFromJar(client, jar)
  const { redirectTo } = await client.logout({
    ...(returnTo ? { returnTo } : {}),
    ...(session?.idToken ? { idToken: session.idToken } : {}),
  })
  const secure = isSecure(client)
  return redirect(
    redirectTo,
    [...planSessionClear(jar, secure), ...planTransactionClear(secure)],
    status,
  )
}

/**
 * POST /auth/logout. Same-origin or a trusted origin only (see logout.ts for
 * the rules); a refused
 * request gets 403 and its cookies are left untouched. `returnTo` comes from a
 * urlencoded form field, else the query string.
 */
async function postLogout(
  client: SSOJetClient,
  request: Request,
  url: URL,
  trusted: ReadonlySet<string>,
): Promise<Response> {
  const appOrigin = new URL(client.config.appBaseUrl).origin
  if (!isAllowedLogoutRequest(request.headers, appOrigin, trusted)) {
    return json({ error: 'forbidden' }, 403)
  }
  let returnTo: string | undefined
  if (isFormContentType(request.headers.get('content-type'))) {
    try {
      returnTo = returnToFromForm(await readLimitedBody(request, MAX_LOGOUT_BODY_BYTES))
    } catch (err) {
      if (!(err instanceof BodyTooLargeError)) throw err
      return json({ error: 'payload_too_large' }, 413)
    }
  }
  return logout(client, request, returnTo ?? url.searchParams.get('returnTo'), 303)
}

function authPath(url: URL): string {
  return url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname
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
 * export const { GET, POST } = handleAuth()
 * ```
 *
 * `POST` serves the same-origin `POST /auth/logout`. `GET /auth/logout` is
 * deprecated and stays on unless `logout.allowGet` is false.
 */
export function handleAuth(options: SSOJetOptions = {}): {
  GET: (request: Request) => Promise<Response>
  POST: (request: Request) => Promise<Response>
} {
  const allowGetLogout = options.logout?.allowGet ?? true
  const warnOnGetLogout = options.logout?.warnOnGet ?? false
  // Validated now, so a bad entry fails at startup rather than on first logout.
  const trustedOrigins = parseTrustedOrigins(options.logout?.trustedOrigins)
  return {
    GET: async (request: Request): Promise<Response> => {
      const client = getClient(options)
      const url = new URL(request.url)
      const path = authPath(url)
      switch (path) {
        case LOGIN_PATH:
          return login(client, url, options)
        case CALLBACK_PATH:
          return callback(client, request, url)
        case LOGOUT_PATH:
          if (!allowGetLogout) {
            return respond(
              405,
              { Allow: 'POST', 'Content-Type': 'application/json' },
              [],
              JSON.stringify({ error: 'method_not_allowed' }),
            )
          }
          if (warnOnGetLogout) warnGetLogoutOnce()
          return logout(client, request, url.searchParams.get('returnTo'), 302)
        case SESSION_PATH:
          return session(client, request)
        default:
          return json({ error: 'not_found' }, 404)
      }
    },
    POST: async (request: Request): Promise<Response> => {
      const client = getClient(options)
      const url = new URL(request.url)
      switch (authPath(url)) {
        case LOGOUT_PATH:
          return postLogout(client, request, url, trustedOrigins)
        case LOGIN_PATH:
        case CALLBACK_PATH:
        case SESSION_PATH:
          return respond(
            405,
            { Allow: 'GET', 'Content-Type': 'application/json' },
            [],
            JSON.stringify({ error: 'method_not_allowed' }),
          )
        default:
          return json({ error: 'not_found' }, 404)
      }
    },
  }
}
