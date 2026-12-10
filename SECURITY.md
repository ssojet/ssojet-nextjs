# Security Policy

## Supported versions

Only the latest released version of `@ssojet/nextjs` receives security fixes.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub private vulnerability reporting:
<https://github.com/ssojet/ssojet-nextjs/security/advisories/new>

Include what you found, how to reproduce it, and the affected version. We aim to
acknowledge a report within 3 business days and will keep you updated until it is fixed.

## Scope

This package handles login cookies and redirects. Reports about open redirects,
session fixation, cookie flags, token exposure or CSRF in the `/auth/*` routes are especially welcome.
Issues in the identity engine itself belong in
[`@ssojet/server-js`](https://github.com/ssojet/ssojet-server-js/security).
