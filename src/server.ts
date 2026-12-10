import { type SessionData, TokenError, type UserClaims } from '@ssojet/server-js'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getClient, isSecure } from './config.js'
import { applyToStore, type CookieJar, planSessionWrite } from './cookies.js'
import { LOGIN_PATH, readValidSession, sessionFromJar } from './handlers.js'
import type { SSOJetOptions } from './types.js'

async function readJar(): Promise<{ jar: CookieJar; store: Awaited<ReturnType<typeof cookies>> }> {
  // `cookies()` is async from Next.js 15; awaiting also works if it is ever sync.
  const store = await cookies()
  const jar: CookieJar = {}
  for (const { name, value } of store.getAll()) jar[name] = value
  return { jar, store }
}

async function currentSession(options: SSOJetOptions): Promise<SessionData | null> {
  const { jar } = await readJar()
  return sessionFromJar(getClient(options), jar)
}

/**
 * The decrypted session for this request, or null. Works in Server Components,
 * Route Handlers and Server Actions. The result contains tokens: never pass it
 * to a Client Component. Use `getUser()` for anything that reaches the browser.
 */
export function getSession(options: SSOJetOptions = {}): Promise<SessionData | null> {
  return currentSession(options)
}

/** The verified user claims, or null when signed out (or the session is invalid). */
export async function getUser(options: SSOJetOptions = {}): Promise<UserClaims | null> {
  return (await currentSession(options))?.user ?? null
}

export interface RequireUserOptions extends SSOJetOptions {
  /** Where to send the user after login. A relative path; server-js rejects anything else. Default "/". */
  returnTo?: string
}

/**
 * Returns the user, or redirects to `/auth/login` (never returns when signed
 * out). Call it in every Server Component, Route Handler or Server Action that
 * reads private data: do not rely on the proxy alone.
 */
export async function requireUser(options: RequireUserOptions = {}): Promise<UserClaims> {
  const { returnTo = '/', ...rest } = options
  const user = await getUser(rest)
  if (user) return user
  return redirect(`${LOGIN_PATH}?returnTo=${encodeURIComponent(returnTo)}`)
}

/**
 * A valid access token for the signed-in user, refreshed when it is about to
 * expire. A refresh rewrites the session cookie, which Next.js only allows in
 * Route Handlers and Server Actions. In a Server Component a refresh cannot be
 * saved, so this throws a TokenError instead of silently losing a rotated
 * refresh token. Throws TokenError when there is no session.
 */
export async function getAccessToken(options: SSOJetOptions = {}): Promise<string> {
  const client = getClient(options)
  const { jar, store } = await readJar()
  const current = await sessionFromJar(client, jar)
  if (!current) throw new TokenError('No authenticated session; sign the user in first')

  const { accessToken, session, changed } = await client.getAccessToken(current)
  if (changed) {
    const ops = planSessionWrite(await client.sealSession(session), jar, {
      secure: isSecure(client),
      ttlSec: client.config.sessionTtlSec,
    })
    try {
      applyToStore(store, ops)
    } catch (cause) {
      throw new TokenError(
        'The access token was refreshed but the session cookie could not be updated here. Call getAccessToken() from a Route Handler or Server Action.',
        { cause },
      )
    }
  }
  return accessToken
}

export interface WithAuthOptions extends SSOJetOptions {
  /** Return false to answer 403. Receives the verified user claims. */
  authorize?: (user: UserClaims) => boolean
}

/**
 * Wraps a Route Handler: 401 JSON when signed out, 403 JSON when `authorize`
 * says no, otherwise calls the handler with the user and session.
 */
export function withAuth<Ctx = unknown>(
  handler: (
    request: Request,
    context: Ctx,
    auth: { user: UserClaims; session: SessionData },
  ) => Response | Promise<Response>,
  options: WithAuthOptions = {},
): (request: Request, context: Ctx) => Promise<Response> {
  const { authorize, ...clientOptions } = options
  return async (request, context) => {
    const session = await readValidSession(getClient(clientOptions), request.headers.get('cookie'))
    if (!session) return Response.json({ error: 'unauthorized' }, { status: 401 })
    if (authorize && !authorize(session.user)) {
      return Response.json({ error: 'forbidden' }, { status: 403 })
    }
    return handler(request, context, { user: session.user, session })
  }
}
