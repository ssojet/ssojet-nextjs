import { ConfigError, SSOJetClient, type SSOJetConfigInput } from '@ssojet/server-js'
import type { SSOJetOptions } from './types.js'

export type EnvRecord = Record<string, string | undefined>

function currentEnv(): EnvRecord {
  return (typeof process !== 'undefined' && process.env ? process.env : {}) as EnvRecord
}

/**
 * Merge explicit options with the environment into the shape SSOJetClient
 * wants. Options win. Missing required values throw a ConfigError that names
 * the environment variable, so the failure is actionable.
 */
export function resolveConfigInput(
  options: SSOJetOptions,
  env: EnvRecord = currentEnv(),
): SSOJetConfigInput {
  const domain = options.domain ?? env.SSOJET_DOMAIN
  const clientId = options.clientId ?? env.SSOJET_CLIENT_ID
  const clientSecret = options.clientSecret ?? env.SSOJET_CLIENT_SECRET
  const appBaseUrl = options.appBaseUrl ?? env.APP_BASE_URL
  const sessionSecrets =
    options.sessionSecrets ??
    (env.SSOJET_SESSION_ENCRYPTION_KEY ? [env.SSOJET_SESSION_ENCRYPTION_KEY] : undefined)

  const missing: string[] = []
  if (!domain) missing.push('SSOJET_DOMAIN')
  if (!clientId) missing.push('SSOJET_CLIENT_ID')
  if (!clientSecret) missing.push('SSOJET_CLIENT_SECRET')
  if (!appBaseUrl) missing.push('APP_BASE_URL')
  if (!sessionSecrets || sessionSecrets.length === 0) missing.push('SSOJET_SESSION_ENCRYPTION_KEY')
  if (!domain || !clientId || !clientSecret || !appBaseUrl || !sessionSecrets || missing.length) {
    throw new ConfigError(
      `Missing SSOJet configuration: ${missing.join(', ')}. Set them as environment variables or pass them as options.`,
    )
  }

  return {
    domain,
    clientId,
    clientSecret,
    appBaseUrl,
    sessionSecrets,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.authorizationParams ? { authorizationParams: options.authorizationParams } : {}),
    ...(options.clockToleranceSec !== undefined
      ? { clockToleranceSec: options.clockToleranceSec }
      : {}),
    ...(options.sessionTtlSec !== undefined ? { sessionTtlSec: options.sessionTtlSec } : {}),
  }
}

let cached: { key: string; client: SSOJetClient } | undefined

/** Builds and memoizes one SSOJetClient per distinct resolved configuration. */
export function getClient(options: SSOJetOptions, env?: EnvRecord): SSOJetClient {
  const input = resolveConfigInput(options, env)
  const key = JSON.stringify(input)
  if (!cached || cached.key !== key) {
    cached = { key, client: new SSOJetClient(input) }
  }
  return cached.client
}

/** Test-only: drop the memoized client. */
export function _resetClientCache(): void {
  cached = undefined
}

export function isSecure(client: SSOJetClient): boolean {
  return client.config.appBaseUrl.startsWith('https:')
}
