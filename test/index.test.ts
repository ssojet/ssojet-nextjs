import { describe, expect, it } from 'vitest'
import * as main from '../src/index.js'
import * as proxy from '../src/proxy.js'

describe('public API', () => {
  it('main entry exports exactly the documented runtime API', () => {
    expect(Object.keys(main).sort()).toEqual(
      [
        'CallbackError',
        'ConfigError',
        'SSOJetError',
        'SessionError',
        'TokenError',
        'claimEquals',
        'claimIncludes',
        'getAccessToken',
        'getSession',
        'getUser',
        'handleAuth',
        'requireUser',
        'withAuth',
      ].sort(),
    )
  })

  it('proxy entry exports ssojetProxy', () => {
    expect(Object.keys(proxy)).toEqual(['ssojetProxy'])
  })

  it('does not export management or internal helpers', () => {
    expect(Object.keys(main)).not.toContain('getClient')
  })
})
