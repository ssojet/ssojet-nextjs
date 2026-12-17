# Examples

All examples assume the [Quick Start](./README.md#quick-start) is done.

- [Show the user in a Server Component](#show-the-user-in-a-server-component)
- [Protect a page](#protect-a-page)
- [Protect an API route](#protect-an-api-route)
- [Role-based access with claims](#role-based-access-with-claims)
- [Call an API with the access token](#call-an-api-with-the-access-token)
- [Sign-in and sign-out links](#sign-in-and-sign-out-links)
- [Check the session from the browser](#check-the-session-from-the-browser)
- [Pass extra parameters to the identity provider](#pass-extra-parameters-to-the-identity-provider)
- [Explicit configuration](#explicit-configuration)
- [Rotate session keys](#rotate-session-keys)

## Show the user in a Server Component

```tsx
import { getUser } from '@ssojet/nextjs'
import { Suspense } from 'react'

export default function Page() {
  return (
    <Suspense fallback={<span>…</span>}>
      <Header />
    </Suspense>
  )
}

async function Header() {
  const user = await getUser()
  return user ? <span>{String(user.email)}</span> : <a href="/auth/login">Sign in</a>
}
```

`getUser()` reads cookies, so this part of the page is rendered per request. Keep the
`<Suspense>` boundary when `cacheComponents` is on (the default in new Next.js 16 apps):
without it `next build` fails. Without `cacheComponents` you can await `getUser()` directly
in the page.

## Protect a page

```tsx
import { requireUser } from '@ssojet/nextjs'
import { Suspense } from 'react'

export default function Billing() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Account />
    </Suspense>
  )
}

async function Account() {
  const user = await requireUser({ returnTo: '/billing' })
  return <p>Signed in as {user.sub}</p>
}
```

Signed-out visitors go to `/auth/login?returnTo=%2Fbilling` and come back after login.

## Protect an API route

```ts
// app/api/me/route.ts
import { withAuth } from '@ssojet/nextjs'

export const GET = withAuth(async (_request, _context, { user }) => {
  return Response.json({ sub: user.sub })
})
```

Signed out gives `401 {"error":"unauthorized"}`.

## Role-based access with claims

```ts
import { claimIncludes, withAuth } from '@ssojet/nextjs'

export const DELETE = withAuth(
  async () => new Response(null, { status: 204 }),
  { authorize: (user) => claimIncludes(user, 'groups', 'admin') },
)
```

Failing `authorize` gives `403 {"error":"forbidden"}`. The same `authorize` option exists on `ssojetProxy()`:

```ts
export const proxy = ssojetProxy({
  authorize: (user) => claimEquals(user, 'role', 'staff'),
})
```

Claim names depend on what your identity provider sends.

## Call an API with the access token

```ts
// app/api/orders/route.ts
import { getAccessToken, withAuth } from '@ssojet/nextjs'

export const GET = withAuth(async () => {
  const token = await getAccessToken() // refreshes and rewrites the cookie when needed
  const res = await fetch('https://api.example.com/orders', {
    headers: { authorization: `Bearer ${token}` },
  })
  return new Response(res.body, { status: res.status })
})
```

Request the `offline_access` scope (it is in the default scope) so a refresh token is available.

## Sign-in and sign-out links

```tsx
<a href="/auth/login?returnTo=/dashboard">Sign in</a>
<form method="post" action="/auth/logout">
  <input type="hidden" name="returnTo" value="/" />
  <button type="submit">Sign out</button>
</form>
```

Use a plain `<a>` tag for sign-in, not `next/link`: the route redirects to another origin.
Sign out with a POST form; the route file must export `POST`
(`export const { GET, POST } = handleAuth()`). `returnTo` must be a path on your own
site; anything else becomes `/`.

The older sign-out link still works but is deprecated (any site can trigger it), and is
refused once you set `logout: { allowGet: false }`:

```tsx
{/* Deprecated */}
<a href="/auth/logout?returnTo=/">Sign out</a>
```

## Check the session from the browser

```ts
const res = await fetch('/auth/session', { credentials: 'include' })
const { isAuthenticated, user } = await res.json()
```

This is the endpoint [`@ssojet/react`](https://github.com/ssojet/ssojet-react) uses.

## Pass extra parameters to the identity provider

Static parameters for every login:

```ts
export const { GET, POST } = handleAuth({ authorizationParams: { prompt: 'login' } })
```

Let `/auth/login?login_hint=...` and `?connection_id=...` through (only allow-listed names
are forwarded). `login_hint` routes to the organization that owns the email's domain;
`connection_id` goes straight to one connection:

```ts
export const { GET, POST } = handleAuth({ forwardLoginParams: ['connection_id', 'login_hint'] })
```

Parameters that would override OIDC basics (`redirect_uri`, `scope`, `state`...) are rejected by server-js.

## Explicit configuration

```ts
const options = {
  domain: 'acme.auth.ssojet.com',
  clientId: process.env.SSOJET_CLIENT_ID,
  clientSecret: process.env.SSOJET_CLIENT_SECRET,
  appBaseUrl: 'https://app.acme.com',
  sessionSecrets: [process.env.SESSION_KEY!],
}
export const { GET, POST } = handleAuth(options)
```

Pass the same options to `ssojetProxy()` and the helpers. The options must be identical everywhere.

## Rotate session keys

Put the new key first and keep the old one until old sessions have expired:

```ts
sessionSecrets: [process.env.NEW_KEY!, process.env.OLD_KEY!]
```
