// Smoke test: both entry points load through require() and expose their API.
const main = require('../dist/index.cjs')
const proxy = require('../dist/proxy.cjs')
const missing = []
for (const name of [
  'handleAuth',
  'getUser',
  'getSession',
  'getAccessToken',
  'requireUser',
  'withAuth',
]) {
  if (typeof main[name] !== 'function') missing.push(`index.${name}`)
}
if (typeof proxy.ssojetProxy !== 'function') missing.push('proxy.ssojetProxy')
if (missing.length > 0) {
  console.error(`FAIL: missing CJS exports: ${missing.join(', ')}`)
  process.exit(1)
}
console.log('OK: CJS entry points load and expose the expected API.')
