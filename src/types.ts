import type { SessionData, UserClaims } from '@ssojet/server-js'

/**
 * Options shared by `handleAuth()`, `ssojetProxy()` and the server helpers.
 * Every field is optional: anything omitted is read from the environment
 * (`SSOJET_DOMAIN`, `SSOJET_CLIENT_ID`, `SSOJET_CLIENT_SECRET`, `APP_BASE_URL`,
 * `SSOJET_SESSION_ENCRYPTION_KEY`). Explicit options always win.
 */
export interface SSOJetOptions {
  domain?: string
  clientId?: string
  clientSecret?: string
  /** Public origin of the app, e.g. "https://myapp.com". Also the redirect_uri base. */
  appBaseUrl?: string
  /** One or more session encryption keys. Decryption tries each; encryption uses the first. */
  sessionSecrets?: string[]
  scope?: string
  /** Static authorization parameters merged into every login request (passed to server-js as is). */
  authorizationParams?: Record<string, string>
  /**
   * Query parameters of `/auth/login` that are copied into `authorizationParams`.
   * Default: none (fail closed). Only list parameters you are happy for any
   * visitor to set, for example `login_hint`.
   */
  forwardLoginParams?: string[]
  clockToleranceSec?: number
  sessionTtlSec?: number
}

/** Shape returned by `GET /auth/session` for a signed-in user. */
export interface SessionUser {
  sub: string
  email: string | null
  name: string | null
  /** Verified ID-token claims minus protocol claims (iss, aud, exp, iat, nonce...). Never tokens. */
  claims: Record<string, unknown>
}

export type SessionResponse =
  | { isAuthenticated: true; user: SessionUser; expiresAt: number }
  | { isAuthenticated: false; user: null }

export type { SessionData, UserClaims }
