# Contributing

Thanks for helping. This is a single-package repo (the root is the package).

## Setup

Requirements: Node.js 20.9 or newer and pnpm 10.24.0 (`corepack enable` picks it up from `packageManager`).

```bash
pnpm install --frozen-lockfile
pnpm check          # biome lint + format check
pnpm typecheck
pnpm test:coverage
pnpm build
pnpm check:edge && pnpm check:cjs && pnpm check:package
```

Run all of these before opening a pull request. CI runs them on Node 20, 22 and 24.

## Rules

- Changes go through pull requests against `main`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commits and for the PR title (a workflow checks it): `feat:` (minor), `fix:` (patch), and `docs:`, `test:`, `chore:`, `ci:` (no release).
- Login logic lives in `@ssojet/server-js`. This package only adapts it to Next.js. Do not copy it here and do not import a management SDK.
- Never weaken the `returnTo` open-redirect guard or return tokens from `/auth/session`.
- Add tests for every behaviour change. Coverage thresholds are enforced.
- Do not commit secrets.

## Releases

release-please opens a Release PR from the commit history. Merging it tags the release and publishes to npm with provenance. Never publish from a laptop.
