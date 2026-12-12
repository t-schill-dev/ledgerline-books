# Security headers and error monitoring

## Headers

`public/_headers` is copied into the build and applied by Cloudflare to every page.

| Header | Why |
|---|---|
| `Content-Security-Policy` | Scripts load only from this site. Data goes only to this site and the Supabase project. Nothing can frame the app. |
| `Strict-Transport-Security` | Browsers stay on HTTPS for a year. |
| `X-Content-Type-Options: nosniff` | Files are never treated as another type. |
| `Referrer-Policy` | Other sites see only the site name, never the page. |
| `Permissions-Policy` | Camera, microphone, location and similar are off. |
| `X-Frame-Options: DENY` | Older browsers' version of "no framing". |

What the policy allows, and why:

- `script-src 'self' https://cdn.plaid.com`: the build has no inline scripts (`inlineCritical` is off in `angular.json`; otherwise Angular adds one). The Plaid host is only used when the optional bank feed is turned on. `frame-src` also allows cdn.plaid.com for its sign-in window.
- `style-src 'self' 'unsafe-inline'`: Angular adds component styles to the page as it runs, and the build inlines the web font CSS. Google Fonts CSS is also allowed in case a build cannot inline it.
- `font-src https://fonts.gstatic.com`: the three web fonts.
- `connect-src`, `img-src`, `frame-src`: the Supabase project (data, sign-in, receipt previews), plus `blob:` for local previews and downloads.

The Supabase address comes from `config/supabase.json`. When a build sets `SUPABASE_URL`, `scripts/set-env.mjs` swaps it in `public/_headers`.

Checks: `npm run check:csp` (run in CI after the build) fails if the build has an inline script or an address the policy does not allow. `src/app/core/security-headers.spec.ts` checks the header file itself.

If a new feature needs another address (a bank feed, an analytics script), add it to the matching directive in `public/_headers`. A blocked request shows up in the browser console as "Refused to ...".

## Error monitoring

The app reports browser errors to `public.client_errors` (migration `20261212000001_client_errors.sql`). Settings → Recent errors shows the newest 15.

- Sources: Angular's error handler, `window` errors, unhandled promise failures.
- Each report is cleaned first: emails, ids, numbers and database-quoted values are removed. The stack keeps file names and line numbers only. The page is saved without ids or query text. No transaction contents are sent.
- The same error is sent once per 10 minutes, at most 5 a minute and 30 per page load.
- Demo mode never sends anything. Errors go to the browser console only.
- Row-level security: a signed-in user can add rows for their own business only, and the owner can read them. Nobody can edit or delete rows from the app.
