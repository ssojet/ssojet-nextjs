import { clearDiscoveryCache, clearJwksCache, SSOJetClient } from '@ssojet/server-js'
import { _resetClientCache } from '../src/config.js'
import type { SSOJetOptions } from '../src/types.js'
import { CLIENT_ID, CLIENT_SECRET, DOMAIN, SESSION_KEY } from './mock-idp.js'

export const APP = 'https://myapp.com'

export const TEST_OPTIONS: SSOJetOptions = {
  domain: DOMAIN,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  appBaseUrl: APP,
  sessionSecrets: [SESSION_KEY],
}

export function resetCaches(): void {
  clearDiscoveryCache()
  clearJwksCache()
  _resetClientCache()
}

/** A client with the same config as TEST_OPTIONS, for sealing hand-made sessions. */
export function testClient(overrides: Partial<SSOJetOptions> = {}): SSOJetClient {
  return new SSOJetClient({
    domain: DOMAIN,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    appBaseUrl: APP,
    sessionSecrets: [SESSION_KEY],
    ...overrides,
  } as ConstructorParameters<typeof SSOJetClient>[0])
}

/** Turn Set-Cookie headers into a request Cookie header, skipping deletions. */
export function cookieHeader(setCookies: string[]): string {
  return setCookies
    .filter((c) => !/Max-Age=0/.test(c))
    .map((c) => c.split(';')[0])
    .join('; ')
}

export function req(path: string, cookie?: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers)
  if (cookie) headers.set('cookie', cookie)
  return new Request(`${APP}${path}`, { ...init, headers })
}
