import type { UserClaims } from '@ssojet/server-js'
import { type NextRequest, NextResponse } from 'next/server'
import { getClient } from './config.js'
import {
  CALLBACK_PATH,
  LOGIN_PATH,
  LOGOUT_PATH,
  readValidSession,
  SESSION_PATH,
} from './handlers.js'
import type { SSOJetOptions } from './types.js'

export interface SSOJetProxyOptions extends SSOJetOptions {
  /**
   * Paths that stay open to signed-out visitors. A string matches the path
   * itself and everything below it ("/pricing" matches "/pricing/team"). A
   * RegExp is tested against the pathname. The four `/auth/*` routes are
   * always open. Everything else requires a session (fail closed).
   */
  publicPaths?: Array<string | RegExp>
  /** Return false to answer 403 for a signed-in user. */
  authorize?: (user: UserClaims) => boolean
}

const AUTH_PATHS = new Set([LOGIN_PATH, CALLBACK_PATH, LOGOUT_PATH, SESSION_PATH])

function matches(pattern: string | RegExp, pathname: string): boolean {
  if (typeof pattern !== 'string') return pattern.test(pathname)
  if (pattern === '/') return pathname === '/'
  const base = pattern.replace(/\/+$/, '')
  return pathname === base || pathname.startsWith(`${base}/`)
}

/** Browsers get a redirect to login. Programmatic JSON clients get a 401. */
function prefersRedirect(request: NextRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false
  const accept = request.headers.get('accept') ?? ''
  return !(accept.includes('application/json') && !accept.includes('text/html'))
}

/**
 * Gate pages behind a session. Export it as `proxy` from `proxy.ts` (Next.js
 * 16) or as `middleware` from `middleware.ts` (Next.js 15).
 *
 * This is a convenience layer, not the only line of defence: also call
 * `requireUser()` wherever private data is read.
 */
export function ssojetProxy(
  options: SSOJetProxyOptions = {},
): (request: NextRequest) => Promise<NextResponse> {
  const { publicPaths = [], authorize, ...clientOptions } = options
  return async (request) => {
    const { pathname, search } = request.nextUrl
    if (AUTH_PATHS.has(pathname) || publicPaths.some((p) => matches(p, pathname))) {
      return NextResponse.next()
    }

    const client = getClient(clientOptions)
    const session = await readValidSession(client, request.headers.get('cookie'))
    if (!session) {
      if (prefersRedirect(request)) {
        const login = new URL(LOGIN_PATH, client.config.appBaseUrl)
        login.searchParams.set('returnTo', `${pathname}${search}`)
        return NextResponse.redirect(login, 302)
      }
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    if (authorize && !authorize(session.user)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }
    return NextResponse.next()
  }
}
