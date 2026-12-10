import { ConfigError } from '@ssojet/server-js'
import { beforeEach, describe, expect, it } from 'vitest'
import { _resetClientCache, getClient, isSecure, resolveConfigInput } from '../src/config.js'
import { TEST_OPTIONS } from './helpers.js'

beforeEach(() => _resetClientCache())

const ENV = {
  SSOJET_DOMAIN: 'env.auth.ssojet.com',
  SSOJET_CLIENT_ID: 'env-id',
  SSOJET_CLIENT_SECRET: 'env-secret',
  APP_BASE_URL: 'http://localhost:3000',
  SSOJET_SESSION_ENCRYPTION_KEY: 'k'.repeat(16) + 'j'.repeat(16),
}

describe('resolveConfigInput', () => {
  it('reads everything from the environment', () => {
    expect(resolveConfigInput({}, ENV)).toEqual({
      domain: 'env.auth.ssojet.com',
      clientId: 'env-id',
      clientSecret: 'env-secret',
      appBaseUrl: 'http://localhost:3000',
      sessionSecrets: [ENV.SSOJET_SESSION_ENCRYPTION_KEY],
    })
  })

  it('explicit options win over the environment and optional fields pass through', () => {
    const input = resolveConfigInput(
      {
        ...TEST_OPTIONS,
        scope: 'openid',
        authorizationParams: { prompt: 'login' },
        clockToleranceSec: 0,
        sessionTtlSec: 5,
      },
      ENV,
    )
    expect(input).toMatchObject({
      domain: TEST_OPTIONS.domain,
      appBaseUrl: 'https://myapp.com',
      scope: 'openid',
      authorizationParams: { prompt: 'login' },
      clockToleranceSec: 0,
      sessionTtlSec: 5,
    })
  })

  it('names every missing environment variable', () => {
    expect(() => resolveConfigInput({}, {})).toThrowError(ConfigError)
    expect(() => resolveConfigInput({}, {})).toThrowError(
      /SSOJET_DOMAIN, SSOJET_CLIENT_ID, SSOJET_CLIENT_SECRET, APP_BASE_URL, SSOJET_SESSION_ENCRYPTION_KEY/,
    )
  })

  it('treats an empty sessionSecrets array as missing', () => {
    expect(() => resolveConfigInput({ ...TEST_OPTIONS, sessionSecrets: [] }, {})).toThrowError(
      /SSOJET_SESSION_ENCRYPTION_KEY/,
    )
  })

  it('falls back to process.env when no env is passed', () => {
    const prev = process.env.SSOJET_DOMAIN
    process.env.SSOJET_DOMAIN = 'from-process.auth.ssojet.com'
    try {
      const { domain: _d, ...rest } = TEST_OPTIONS
      expect(resolveConfigInput(rest).domain).toBe('from-process.auth.ssojet.com')
    } finally {
      if (prev === undefined) delete process.env.SSOJET_DOMAIN
      else process.env.SSOJET_DOMAIN = prev
    }
  })
})

describe('getClient', () => {
  it('memoizes per resolved config and rebuilds when it changes', () => {
    const a = getClient(TEST_OPTIONS)
    expect(getClient(TEST_OPTIONS)).toBe(a)
    expect(getClient({ ...TEST_OPTIONS, clientId: 'other' })).not.toBe(a)
  })

  it('isSecure follows the scheme of appBaseUrl', () => {
    expect(isSecure(getClient(TEST_OPTIONS))).toBe(true)
    expect(isSecure(getClient({ ...TEST_OPTIONS, appBaseUrl: 'http://localhost:3000' }))).toBe(
      false,
    )
  })
})
