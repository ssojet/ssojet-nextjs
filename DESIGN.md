# Design notes: @ssojet/nextjs

Status: built in one-shot local mode. Nothing was pushed, published or created on GitHub or npm.
Review the decisions below. Items under "Decisions needing user confirmation" were made conservatively and are reversible.

## Facts checked (2026-12-10)

| Fact | Source |
|---|---|
| Next.js `latest` is 16.5.1, engines `node >=20.9.0`, peer `react ^18.2 or ^19` | `npm view next dist-tags engines` |
| Other dist-tags: `next-15-3` 15.3.9, `backport` 15.5.29, `next-14` 14.2.35, `next-13` 13.5.11 | `npm view next dist-tags` |
| In Next.js 16 the `middleware` file convention is deprecated and renamed `proxy` (`proxy.ts`, export `proxy` or default). Proxy runs on the Node.js runtime; the `runtime` option is not allowed there | nextjs.org docs, file-conventions/proxy |
| `cookies()` is async since 15 (sync access still works in 15 but is deprecated). Cookies can be set only in Server Functions and Route Handlers, not while rendering | nextjs.org docs, functions/cookies |
| `@ssojet/server-js` 0.2.0 is on npm, ships ESM + CJS | `npm view @ssojet/server-js` |
| `@ssojet/nextjs` is free on npm (404). `ssojet/ssojet-nextjs` is free on GitHub (404) | `npm view`, `gh api` (read-only) |
| `@ssojet/ssokit-next` = "Next.js route handlers" inside the SSOKit team-management monorepo (members, invites, roles, SCIM webhooks) | `gh api repos/ssojet/ssokit` (read-only) |

## Decisions

| # | Decision | Reason |
|---|---|---|
| 1 | Supported Next.js: `^15.0.0 \|\| ^16.0.0` (peer dependency) | Both are current lines; the async `cookies()` API is the same in both. 13 and 14 have sync `cookies()` and are not tested, so not claimed |
| 2 | Minimum Node.js: `>=20.9.0` | Real minimum of Next.js 16 (`engines`). Tested on Node 20.20.2 and 24.11.1 |
| 3 | Two entry points: `@ssojet/nextjs` and `@ssojet/nextjs/proxy` | The proxy must not import `next/headers`/`next/navigation` (keeps the Edge middleware bundle small and safe on Next 15) |
| 4 | Same function for both conventions: `ssojetProxy()`. User exports it as `proxy` (16) or `middleware` (15) | Names differ per version; the logic does not. It only uses Web APIs, so it runs on Edge (15) and Node (16) |
| 5 | Route handlers are plain Web `Request -> Response`, with hand-written `Set-Cookie` serialization | Testable without a Next runtime, works on Node and Edge, and avoids depending on `next/headers` cookie-write semantics in routes |
| 6 | Server helpers use `await cookies()` from `next/headers` | The documented way to read cookies in Server Components |
| 7 | `handleAuth()` returns `{ GET, POST }`, mounted at `app/auth/[...ssojet]/route.ts` | One file serves all four routes. `POST` serves only `/auth/logout` (405 on the other routes). Unknown `/auth/*` paths get 404 JSON |
| 8 | Cookie names, flags and chunking identical to `@ssojet/hono` (`__ssojet_session`, `__ssojet_tx`, HttpOnly, SameSite=Lax, Path=/, Secure on https, Max-Age 600 for transaction) | Cross-adapter parity |
| 9 | Env var names identical to `@ssojet/hono` | Parity |
| 10 | Config is options or env, memoized per resolved config | Same as hono |
| 11 | Guards: `claimEquals(user, claim, value)` and `claimIncludes(user, claim, ...values)` are pure predicates, used with `authorize` options and `withAuth` | Next has no Hono-style middleware chain. Names match hono |
| 12 | Proxy is fail closed: all matched paths need a session except the four auth routes and `publicPaths` | Safer default than an allow-list of protected paths |
| 13 | Login redirect URL is built from `appBaseUrl`, not the request Host | Host headers behind proxies can be wrong or forged |
| 14 | Browsers (GET/HEAD, not JSON-only Accept) are redirected; others get 401 JSON | Next client navigations (RSC) follow the redirect correctly |
| 15 | Defence in depth: `requireUser()` and `withAuth()` exist and README says not to rely on the proxy alone | Past Next.js middleware bypass vulnerabilities |
| 16 | `getAccessToken()` refreshes and rewrites the cookie. In Server Components (read-only cookies) it throws `TokenError` instead of returning a token whose rotated refresh token would be lost | Conservative: never silently lose a refresh token |
| 17 | `/auth/session`: `Cache-Control: no-store`, `Vary: Cookie`, body built field by field (cannot leak tokens), claims minus protocol claims, `email`/`name` are `null` when absent | Shared contract. Tests assert no token strings appear |
| 18 | Callback errors: 400 `{"error":"authentication_failed"}` for `CallbackError`, else 500, same body; transaction cookie always cleared; IdP text never echoed | Same as hono |
| 19 | Imports are bare `next/headers`, `next/navigation`, `next/server` | Verified with a real Next 16.5.1 Turbopack build: the `.js`-suffixed form broke `next build` for a route handler. Consequence: the ESM build cannot be imported in plain Node outside a bundler (Next bundles it). The CJS build loads fine |
| 20 | Single-package repo, version `0.0.0`, release-please `bump-minor-pre-major` so the first `feat` releases 0.1.0 | Prompt and server-js template |
| 21 | `/auth/login` forwards **no** query parameters unless listed in `forwardLoginParams` | hono forwards `connection, organization, login_hint, prompt` from any visitor. Conservative: opt-in only |

## Decisions needing user confirmation

| # | Question | What I did (most conservative) |
|---|---|---|
| A | Repo name `ssojet/ssojet-nextjs` and package `@ssojet/nextjs` | Both are free. Used as proposed. Not created anywhere |
| B | Per-customer login parameter (tenant / connection / domain hint) | NOT implemented. Only server-js `authorizationParams` pass-through (static option) and an opt-in `forwardLoginParams` allow-list. No parameter name is assumed |
| C | Public PKCE client support in the SSOJet OIDC app | Not needed: this SDK is a confidential-client backend adapter (client secret stays on the server) |
| D | `expiresAt` meaning in `/auth/session` | Access token expiry from the session (the only expiry server-js exposes). `isAuthenticated` stays true while the session cookie is valid, so `expiresAt` can be in the past when a refresh is pending. Confirm this matches `@ssojet/react` expectations |
| E | `claims` content and `email`/`name` as `null` | Claims = verified ID token claims minus protocol claims. `email`/`name` `null` when absent (contract examples show strings only) |
| F | Support Next.js 13.5 and 14 (WorkOS supports them) | Not claimed. Peer range is 15 and 16 only |
| G | npm first publish and Trusted Publisher for a package that does not exist yet | Not decided. Workflow assumes Trusted Publishing is set up first (needs the package to exist or npm's "pending publisher" feature: read npm docs and confirm). Nothing was published |
| H | CODEOWNERS owner | `@carter-williamss` (no team name was given; replace with an org team) |
| I | SECURITY.md contact | GitHub private vulnerability reporting (must be enabled on the repo). No email invented |
| J | Release PR token | Same as server-js: optional `RELEASE_PLEASE_TOKEN` secret; default token will not trigger CI on Release PRs |
| K | `/auth/logout` accepts GET (shared contract) | `POST /auth/logout` added with same-origin verification (Sec-Fetch-Site, Origin, Referer). GET stays on by default and is silent (`logout.warnOnGet: true` warns once); `logout.allowGet: false` turns it off; the next major defaults it to `false`. SSOJet has no `end_session_endpoint`, so logout is local only |
| L | `basePath` / i18n prefixes | Unsupported (server-js fixes the callback at `/auth/callback`). Documented |
| M | `ssokit` | Untouched, no dependency. README states the difference |

## File layout

```
src/
  index.ts      public API (main entry)
  proxy.ts      ssojetProxy (separate entry, no next/headers)
  handlers.ts   handleAuth, the four /auth/* routes
  server.ts     getUser, getSession, requireUser, getAccessToken, withAuth
  cookies.ts    parse, plan (set/delete/chunk), serialize
  claims.ts     /auth/session body, claimEquals, claimIncludes
  config.ts     options + env -> memoized SSOJetClient
  types.ts
test/           vitest, mock IdP (copied from hono), real NextRequest for proxy tests
```

## Verified against real Next.js (outside this repo, in a scratch app)

Built and ran a minimal app with the packed tarball: Next 16.5.1 (Turbopack, `proxy.ts`) and Next 15.5.29 (`middleware.ts`, Edge).
Checked: build passes, `/auth/session` returns the logged-out body with `no-store`, `/dashboard` redirects to `/auth/login?returnTo=...`, `/api/me` gives 401 JSON for JSON clients.
NOT verified: a real login against the SSOJet IdP (no credentials, no network login), and Playwright end-to-end (planned with the sample app).
