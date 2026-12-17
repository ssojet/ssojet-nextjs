<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://ssojet.com/images/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="https://ssojet.com/images/logo-black.png">
    <img alt="SSOJet" src="https://ssojet.com/images/logo-black.png" width="220">
  </picture>

# @ssojet/nextjs

**SSOJet login for the Next.js App Router**

Add enterprise SSO (OpenID Connect) to a Next.js app: route handlers, Server Component helpers and a proxy guard.

<p>
  <a href="https://www.npmjs.com/package/@ssojet/nextjs"><img src="https://img.shields.io/npm/v/%40ssojet%2Fnextjs" alt="Release"></a>
  <a href="https://www.npmjs.com/package/@ssojet/nextjs"><img src="https://img.shields.io/npm/dm/%40ssojet%2Fnextjs" alt="Downloads"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
</p>

<a href="https://ssojet.com/docs">Documentation</a> -
<a href="#features">Features</a> -
<a href="#quick-start">Getting Started</a> -
<a href="#api-reference">API Reference</a> -
<a href="#reporting-issues">Feedback</a>
</div>

---

`@ssojet/nextjs` is a thin Next.js adapter over
[`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js), the SSOJet
OpenID Connect engine. It does not contain any login logic of its own and it
never imports a management SDK.

## Features

- The four standard routes: `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session`
- Authorization code flow with PKCE, `state` and `nonce`, ID token verification (all in server-js)
- Encrypted, `HttpOnly` cookie session. No tokens ever reach the browser
- `getUser()`, `getSession()`, `requireUser()`, `getAccessToken()` for Server Components, Route Handlers and Server Actions
- `ssojetProxy()` to gate pages (`proxy.ts` on Next.js 16, `middleware.ts` on 15), Edge-safe
- `withAuth()` for API route handlers (401 and 403 JSON), plus `claimEquals()` and `claimIncludes()`
- Open-redirect protection on `returnTo`, enforced by server-js
- ESM and CJS builds, strict TypeScript types
- `/auth/session` follows the contract shared by every SSOJet adapter, so [`@ssojet/react`](https://github.com/ssojet/ssojet-react) works unchanged

## Why SSOJet?

Enterprise customers want to sign in with their own identity provider (Okta,
Microsoft Entra ID, Google Workspace, OneLogin...). SSOJet brokers SAML and OIDC for
you. This package is the shortest path from `npx create-next-app` to a working login.

### How is this different from `@ssojet/ssokit-next`?

| | `@ssojet/nextjs` (this package) | `@ssojet/ssokit-next` |
|---|---|---|
| Purpose | Log your users in | Team management UI helpers (members, invites, roles, SCIM webhooks) |
| Built on | `@ssojet/server-js` (OIDC login) | SSOKit and the SSOJet management APIs |
| Use it when | You need "Log in with SSO" and a session | You need to build team management screens |

They solve different problems and do not depend on each other.

## Requirements

| | Supported |
|---|---|
| Next.js | 15.x and 16.x (App Router) |
| Node.js | 20.9 or newer (the minimum of Next.js itself) |
| Runtime | Node.js, and Edge for `ssojetProxy()` |

Tested against Next.js 16.5 and 15.5. Next.js 13 and 14 are not supported.

## Quick Start

```bash
npm install @ssojet/nextjs
```

Create `.env.local`:

```bash
SSOJET_DOMAIN=your-tenant.auth.ssojet.com
SSOJET_CLIENT_ID=your-client-id
SSOJET_CLIENT_SECRET=your-client-secret
SSOJET_SESSION_ENCRYPTION_KEY=   # openssl rand -base64 32
APP_BASE_URL=http://localhost:3000
```

Register `${APP_BASE_URL}/auth/callback` as an allowed callback URL in your SSOJet dashboard.

**1. Mount the routes** in `app/auth/[...ssojet]/route.ts`:

```ts
import { handleAuth } from '@ssojet/nextjs'

export const { GET, POST } = handleAuth()
```

**2. Guard pages** with the proxy. On Next.js 16 create `proxy.ts` in the project root:

```ts
import { ssojetProxy } from '@ssojet/nextjs/proxy'

export const proxy = ssojetProxy({ publicPaths: ['/'] })

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
```

On Next.js 15 the file is `middleware.ts` and the export is named `middleware` (see [Next.js 15](#nextjs-15)).

**3. Read the user** in a Server Component, inside `<Suspense>`:

```tsx
// app/dashboard/page.tsx
import { requireUser } from '@ssojet/nextjs'
import { Suspense } from 'react'

export default function Dashboard() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Greeting />
    </Suspense>
  )
}

async function Greeting() {
  const user = await requireUser({ returnTo: '/dashboard' })
  return <h1>Hello {String(user.name ?? user.sub)}</h1>
}
```

`getUser()` and `requireUser()` read the request's cookies, so that part of the page renders
per request. With `cacheComponents: true` in `next.config.ts` (the default in new
`create-next-app` projects on Next.js 16), reading request data outside a `<Suspense>`
boundary fails `next build` with "Next.js encountered uncached or runtime data during
prerendering". The boundary lets the rest of the page stay static. Without
`cacheComponents` you can call the helpers directly in the page component.

Visit `/auth/login` to sign in. Sign out with a POST form to `/auth/logout` (see [Logout](#logout)). More recipes are in [EXAMPLES.md](./EXAMPLES.md).

## How it works

```
Browser -> /auth/login -> SSOJet (your IdP) -> /auth/callback -> encrypted cookie -> your pages
```

1. `GET /auth/login?returnTo=/x` stores a short-lived signed transaction cookie and redirects to SSOJet.
2. SSOJet redirects to `/auth/callback`. The code is exchanged, the ID token verified, and the session sealed into an `HttpOnly` cookie.
3. Pages read the session from the cookie. Cookies are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` whenever `APP_BASE_URL` is https.

## API Reference

### Main entry: `@ssojet/nextjs`

| Export | Description |
|---|---|
| `handleAuth(options?)` | Returns `{ GET }` serving the four `/auth/*` routes |
| `getUser(options?)` | Verified user claims or `null` (Server Components, Route Handlers, Server Actions) |
| `getSession(options?)` | Full session or `null`. Contains tokens: keep it on the server |
| `requireUser({ returnTo? })` | User, or redirect to `/auth/login` |
| `getAccessToken(options?)` | Valid access token, refreshed when needed (see below) |
| `withAuth(handler, { authorize? })` | Wrap a Route Handler: 401 when signed out, 403 when `authorize` returns false |
| `claimEquals(user, claim, value)` | True when the claim equals the value |
| `claimIncludes(user, claim, ...values)` | True when an array (or space-separated) claim has all values |
| `ConfigError`, `CallbackError`, `SessionError`, `TokenError`, `SSOJetError` | Error classes re-exported from server-js |

### Proxy entry: `@ssojet/nextjs/proxy`

| Export | Description |
|---|---|
| `ssojetProxy({ publicPaths?, authorize? })` | Redirect signed-out browsers to login, answer 401 JSON to API clients, 403 when `authorize` returns false |

The proxy is **fail closed**: every path it runs on needs a session, except the four
`/auth/*` routes and your `publicPaths`. A string path matches itself and its
children; a `RegExp` is tested against the pathname.

### Options

All functions take the same optional options. Anything omitted comes from the environment.

| Option | Environment variable |
|---|---|
| `domain` | `SSOJET_DOMAIN` |
| `clientId` | `SSOJET_CLIENT_ID` |
| `clientSecret` | `SSOJET_CLIENT_SECRET` |
| `appBaseUrl` | `APP_BASE_URL` |
| `sessionSecrets` (array, first encrypts, all decrypt) | `SSOJET_SESSION_ENCRYPTION_KEY` |
| `scope`, `authorizationParams`, `clockToleranceSec`, `sessionTtlSec` | none |
| `forwardLoginParams` (array of `/auth/login` query params copied to the IdP, default none) | none |
| `logout` (`{ allowGet?: boolean, warnOnGet?: boolean, trustedOrigins?: string[] }`, `allowGet` defaults to `true`, `warnOnGet` to `false`; read by `handleAuth()`, see [Logout](#logout)) | none |

### `GET /auth/session`

Always `200`, always JSON, never cached. It never contains tokens.

```json
{ "isAuthenticated": true,
  "user": { "sub": "...", "email": "...", "name": "...", "claims": {} },
  "expiresAt": 1730000000 }
```

```json
{ "isAuthenticated": false, "user": null }
```

`email` and `name` are `null` when the ID token has none. `claims` holds the verified ID
token claims except protocol ones (`iss`, `aud`, `exp`, `iat`, `nbf`, `nonce`, `at_hash`,
`c_hash`, `jti`). `expiresAt` is the access token expiry in Unix seconds.
An invalid, expired, tampered or other-tenant cookie is reported as signed out.

### Access tokens

`getAccessToken()` refreshes an expiring token and rewrites the session cookie. Next.js
only allows writing cookies in Route Handlers and Server Actions, so call it from there.
In a Server Component a refresh cannot be saved, and the function throws a `TokenError`
rather than silently dropping a rotated refresh token.

## Next.js 15

Same code, different file name. Create `middleware.ts` and export it as `middleware`:

```ts
import { ssojetProxy } from '@ssojet/nextjs/proxy'

export const middleware = ssojetProxy({ publicPaths: ['/'] })
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
```

Next.js 16 renamed `middleware` to `proxy` (the old name is deprecated) and `proxy`
always runs on the Node.js runtime. `ssojetProxy()` uses only Web APIs, so it works in both.

## Security notes

- Do not rely on the proxy alone. Call `requireUser()` (or `withAuth()`) wherever private data is read. Next.js has had middleware bypass vulnerabilities in the past.
- `POST /auth/logout` accepts same-origin requests only (see [Logout](#logout)). The deprecated `GET /auth/logout` is still on by default, and any third-party page can sign a user out through it; turn it off with `logout: { allowGet: false }`.
- IdP error text from the callback is never echoed back.
- Never expose `getSession()` output to Client Components: it contains tokens.
- `basePath` and i18n path prefixes are not supported yet: the routes must live at `/auth/*`.

## Logout

SSOJet does not advertise an `end_session_endpoint` today, so `/auth/logout` clears the
cookies and redirects to `returnTo`; the SSOJet session survives. Once SSOJet adds the
endpoint, full RP-initiated logout starts working with no change here.

Export `POST` from the route file (`export const { GET, POST } = handleAuth()`) and
sign out with a plain HTML form. No server action or client JavaScript is needed:

```tsx
<form method="post" action="/auth/logout">
  <input type="hidden" name="returnTo" value="/goodbye" />
  <button type="submit">Sign out</button>
</form>
```

`POST /auth/logout` answers `303 See Other` with the same redirect the GET route gives.
`returnTo` is read from the form field, else from the query string, and goes through the
same open-redirect check as login. Form bodies over 4 KB are refused with `413`.

**Cross-site request protection.** The POST route only accepts requests from your own
origin, using standard origin verification (OWASP CSRF Prevention Cheat Sheet, "Fetch
Metadata" and "Verifying Origin With Standard Headers"):

1. `Sec-Fetch-Site: same-origin` or `none` is accepted. Any other value (`same-site`,
   `cross-site`) is accepted only when `Origin` is listed in `logout.trustedOrigins`.
2. Without it, `Origin` must equal the origin of `APP_BASE_URL` or be listed in
   `logout.trustedOrigins`.
3. With neither header, `Referer` must be on one of those origins.
4. Otherwise the answer is `403` and the session is left alone.

No CSRF token is needed: browsers set these headers and page scripts cannot forge them.
`APP_BASE_URL` must be the public URL users see.

### GET logout is deprecated

`GET /auth/logout` still works exactly as before, so existing `<a href="/auth/logout">`
links keep working. It is deprecated because any other site can sign your users out with
it (for example with an `<img>` tag). Set `logout: { warnOnGet: true }` to have the first
GET logout in a process print one `console.warn` as a reminder to migrate. It is off by
default, so your log output does not change.

```ts
// app/auth/[...ssojet]/route.ts
export const { GET, POST } = handleAuth({
  logout: {
    allowGet: false, // GET /auth/logout answers 405 with `Allow: POST`
    // warnOnGet: true, // or keep GET and print a one-time reminder
  },
})
```

| Option | Default | Effect |
|---|---|---|
| `logout.allowGet` | `true` | Serve `GET /auth/logout`. When `false`, GET answers `405` with `Allow: POST`. |
| `logout.warnOnGet` | `false` | Print a one-time deprecation warning when GET is used. |
| `logout.trustedOrigins` | `[]` | Other origins allowed to `POST /auth/logout`, e.g. `['https://app.example.com']`. |

**A single-page app on another origin.** If your front end is served from a different
origin than this Next.js app (for example `https://app.example.com` calling
`https://api.example.com`), list it so its POST logout is accepted once GET is off:

```ts
export const { GET, POST } = handleAuth({
  logout: { allowGet: false, trustedOrigins: ['https://app.example.com'] },
})
```

Each entry must be exactly an origin: `scheme://host[:port]`, no path, no trailing slash,
and `https` unless the host is `localhost`, `127.0.0.1` or `[::1]`. Entries are compared
exactly (lowercase host, no default port). A bad entry throws `ConfigError` when
`handleAuth()` is called, so it fails at startup. List only origins you control: any page
on a listed origin can sign your users out.

**Migrating.**

1. Change the route file to `export const { GET, POST } = handleAuth()`. A route file that
   only exports `GET` keeps working as before, but Next.js answers `405` to the POST form.
2. Replace logout links with the form above.
3. Set `logout: { allowGet: false }`. The next major version will default `allowGet` to `false`.

A deprecated link looks like this and keeps working until then:

```tsx
{/* Deprecated: works while logout.allowGet is true (the default in 0.x). */}
<a href="/auth/logout">Sign out</a>
```

## Per-customer login

SSOJet's authorize endpoint routes a login with two parameters:

- `connection_id` sends the user straight to one connection (one customer's identity provider).
- `login_hint` takes the user's email and routes to the organization that owns its domain.

`/auth/login` forwards no query parameters unless you allow-list them with
`forwardLoginParams`:

```ts
// app/auth/[...ssojet]/route.ts
import { handleAuth } from '@ssojet/nextjs'

export const { GET, POST } = handleAuth({ forwardLoginParams: ['connection_id', 'login_hint'] })
```

Then link to login with either one:

```tsx
<a href="/auth/login?login_hint=ada%40acme.com&returnTo=/dashboard">Continue with SSO</a>
<a href="/auth/login?connection_id=YOUR_CONNECTION_ID">Sign in with Acme</a>
```

This is also what `login({ connectionId, loginHint })` in
[`@ssojet/react`](https://github.com/ssojet/ssojet-react) sends. Only list parameters
you are happy for any visitor to set. To pin a value for every login instead, use
`authorizationParams`, for example `handleAuth({ authorizationParams: { connection_id: '...' } })`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Missing SSOJet configuration: ...` | Set the named environment variables or pass options |
| Callback returns `{"error":"authentication_failed"}` | Cookies blocked, login expired, or wrong callback URL. Check `${APP_BASE_URL}/auth/callback` is registered |
| Session cookie missing on http | Expected for `Secure`: use `http://localhost` or https |
| Redirect loops | Exclude `/_next/*` and static files in the proxy `matcher` |
| `getAccessToken` throws in a Server Component | Call it from a Route Handler or Server Action |

## Related SDKs

[`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js) (core),
[`@ssojet/hono`](https://github.com/ssojet/ssojet-hono),
[`@ssojet/react`](https://github.com/ssojet/ssojet-react).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Releases are automated with release-please.

## Reporting issues

Open an issue at <https://github.com/ssojet/ssojet-nextjs/issues>. For security problems
see [SECURITY.md](./SECURITY.md) and do not file a public issue.

## Vulnerability Reporting

Please follow [SECURITY.md](./SECURITY.md).

## License

MIT
