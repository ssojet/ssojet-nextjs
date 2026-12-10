import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export const DOMAIN = 'test-tenant.auth.ssojet.com'
export const ISSUER = `https://${DOMAIN}/`
export const CLIENT_ID = 'client-abc'
export const CLIENT_SECRET = 'secret-xyz'
export const SESSION_KEY = 'a-session-secret-at-least-32-characters!!'

export interface MockIdp {
  install(): () => void
  /** Overrides applied to the id_token issued by the token endpoint. */
  idTokenOverrides: Record<string, unknown>
  calls: Array<{ url: string; method: string; body?: string | undefined }>
  tokenResponse: Record<string, unknown>
  supportsEndSession: boolean
  /** When set, the token endpoint answers with this status and an error body. */
  tokenErrorStatus: number | undefined
}

export async function createMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }

  const mock: MockIdp = {
    idTokenOverrides: {},
    calls: [],
    supportsEndSession: false,
    tokenErrorStatus: undefined,
    tokenResponse: {
      access_token: 'at-1',
      refresh_token: 'rt-1',
      token_type: 'Bearer',
      expires_in: 3600,
    },
    install: () => () => {},
  }

  async function issueIdToken(overrides: Record<string, unknown>) {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      nonce: 'test-nonce',
      email: 'user@example.com',
      name: 'Test User',
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey)
  }

  mock.install = () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      mock.calls.push({ url, method, body })
      const json = (d: unknown, s = 200) =>
        new Response(JSON.stringify(d), {
          status: s,
          headers: { 'content-type': 'application/json' },
        })

      if (url.endsWith('/.well-known/openid-configuration')) {
        const doc: Record<string, unknown> = {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}authorize`,
          token_endpoint: `${ISSUER}oauth2/token`,
          userinfo_endpoint: `${ISSUER}userinfo`,
          jwks_uri: `${ISSUER}.well-known/jwks.json`,
          code_challenge_methods_supported: ['S256'],
          id_token_signing_alg_values_supported: ['RS256'],
        }
        if (mock.supportsEndSession) doc.end_session_endpoint = `${ISSUER}oidc/logout`
        return json(doc)
      }
      if (url.endsWith('/.well-known/jwks.json')) return json({ keys: [jwk] })
      if (url.endsWith('/oauth2/token')) {
        if (mock.tokenErrorStatus) return json({ error: 'invalid_grant' }, mock.tokenErrorStatus)
        return json({ ...mock.tokenResponse, id_token: await issueIdToken(mock.idTokenOverrides) })
      }
      return json({ error: 'not_found' }, 404)
    }) as typeof fetch
    return () => {
      globalThis.fetch = original
    }
  }

  return mock
}
