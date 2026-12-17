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
  /** How `/auth/logout` may be called. Read by `handleAuth()`. See {@link LogoutOptions}. */
  logout?: LogoutOptions
}

/**
 * Options for `/auth/logout`. `POST /auth/logout` (the `POST` export of
 * `handleAuth()`) is always served and only accepts requests from the app's own origin or
 * `trustedOrigins`.
 */
export interface LogoutOptions {
  /**
   * Serve `GET /auth/logout` as well. Defaults to `true` so existing logout
   * links keep working. A GET logout can be triggered by another site (for
   * example with an `<img>` tag), so set this to `false` once the app logs out
   * with a POST form; GET then answers `405` with `Allow: POST`.
   * The next major version will default this to `false`.
   */
  allowGet?: boolean
  /**
   * Print a one-time deprecation warning (per process) the first time
   * `GET /auth/logout` is used. Defaults to `false`, so log output is
   * unchanged for existing apps. Set `true` to be reminded to migrate.
   */
  warnOnGet?: boolean
  /**
   * Extra origins, besides the app's own (`appBaseUrl`), allowed to send
   * `POST /auth/logout`. Use it for a single-page app served from another
   * origin, such as `https://app.example.com`. Each entry must be exactly an
   * origin: `scheme://host[:port]`, no path or trailing slash, and https unless
   * the host is `localhost`, `127.0.0.1` or `[::1]`. A bad entry throws
   * `ConfigError` when `handleAuth()` is called. Matched exactly.
   */
  trustedOrigins?: string[]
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
