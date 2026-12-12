# Ledgerline Books: production readiness plan

Written 12 December 2026 from a read of `main` and `uat` (they match apart from the README note and the license). The live database was not checked. Hour estimates are rough and cover build plus tests.

## Where things stand

Built: sign-in, password reset, idle sign-out, guest demo, setup wizard, dashboard, review queue, rules, CSV import, file filing, reports (Schedule C, 1099-NEC, mileage, CSV export), tax estimate, category manager, weekly encrypted backup to R2, daily keep-awake, CI with row-level security tests.

Not built: 2FA, split transactions screen, reconciliation, closed-period screen, safe harbor and quarterly export, Claude categorization, Claude document reading, bank feed, claude.ai connector, backup failure alert, restore test, security headers, error monitoring.

Note: the branch `feature/reconciler-handling` deletes the CI workflows, the database tests and `config/supabase.json`. Do not merge it. Close it or rebuild it after step 1.

## Phase 1: must-have before real use (about 35-50 h)

| #   | Item                                                   | Hours | Done when                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1 | Backup restore test and failure alert                  | 3-4   | A restore into a scratch project is proven and written down. A failed backup run sends an email.                                                                                                                                                                                                                                  |
| 1.2 | Two-factor sign-in (authenticator app, recovery codes) | 4-6   | Sign-in needs the code. Recovery codes work. Tests cover it. **Status: [x] built on `feature/two-factor-sign-in`, waiting for the database migration and a UAT check.**                                                                                                                                                           |
| 1.3 | Access control and roles                               | 6-10  | Owner, and an assistant role with full Books access through their own account. The hub sign-in link is agreed with the hub plan. Row-level security tests cover each role. **Status: [x] built on `feature/roles-access` (the hub sign-in link is still to be agreed), waiting for the database migration and a UAT check.**      |
| 1.4 | Closed-period screen                                   | 4-6   | Close a month, see it locked, reopen with a reason. The existing database protection is used.                                                                                                                                                                                                                                     |
| 1.5 | Splits screen                                          | 4-6   | One transaction can be split across categories, with totals that must match. Reports use the splits.                                                                                                                                                                                                                              |
| 1.6 | Reconciliation                                         | 8-12  | Match against a statement, show the difference, mark a month reconciled.                                                                                                                                                                                                                                                          |
| 1.7 | Tax accuracy: safe harbor and quarterly export         | 6-10  | Estimate checked against current IRS figures. Safe harbor shown. A 1040-ES style export exists. The owner's CPA reviews it. **Status: built on branch `feature/tax-safe-harbor`; figures checked against IRS sources on 2026-12-12; migration `20261212000007` and CPA review (`docs/tax-review-for-cpa.md`) pending the owner.** |
| 1.8 | Security headers and error monitoring                  | 3-4   | `_headers` with a content security policy. Errors are reported somewhere the owner sees.                                                                                                                                                                                                                                          |
| 1.9 | Accessibility pass                                     | 4-6   | Keyboard and screen reader check against WCAG 2.2 AA. The owner decides first whether Books counts as an internal screen.                                                                                                                                                                                                         |

Order: 1.1, 1.2, 1.3, 1.8 first (safety), then 1.4 to 1.7 (accuracy), then 1.9.

## Status

- [x] 1.1 Backup failure alert, daily staleness check, restore test script and workflow (`docs/restore-test.md`). Still to do by the owner: set the alert secret and variable, run the restore test once, record it.
- [x] 1.8 `public/_headers` with a content security policy, and a Recent errors panel in Settings fed by `client_errors` (`docs/security-headers.md`). Still to do by the owner: apply migration `20261212000001_client_errors.sql`, check a UAT deploy for blocked requests in the browser console.

## Phase 2: nice-to-have (about 40-60 h)

| #   | Item                       | Hours | Notes                                                                             |
| --- | -------------------------- | ----- | --------------------------------------------------------------------------------- |
| 2.1 | Claude categorization      | 6-8   | Suggests a category and shows why. Never posts on its own. Rules still run first. |
| 2.2 | Claude document reading    | 6-8   | Reads a receipt or statement into a draft transaction for review.                 |
| 2.3 | Bank feed (Teller)         | 12-20 | Read-only feed into the review queue.                                             |
| 2.4 | claude.ai connector (MCP)  | 8-12  | Read-first, with writes behind approval.                                          |
| 2.5 | Polish and unplanned fixes | 8-12  | Left over from owner testing.                                                     |

## Owner-only to-dos

- Keep the Supabase GitHub integration "Deploy to production" OFF. Migrations were run by hand.
- Decide Free plan versus paid. Free projects pause. The keep-awake job covers this for now.
- Keep the backup passphrase and R2 keys in a password manager, and run one restore test.
- Settle the open decisions in `design.md` (D1, D9, D15, D17, D19, D23, D25).
- Ask the CPA to review the tax logic before first real use.
- Decide whether Books screens need full screen reader support.

## Risks to watch

- The live migration state is unverified, because the Supabase project is in a private org.
- Tax figures are for 2026 and need a yearly update step.
- Free-plan limits on storage and database size.

## Status

- [x] 1.6 Reconciliation (per-account reconcile screen)
- [x] 1.4 Closed-period screen (Settings, Close the books)
- [x] 1.5 Splits screen (splits editor in the transaction drawer)

## Status (Phase 2)

| #                             | Status                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.1 Claude categorization     | Built, off by default. Needs the owner's key, migration `20261212000008` and a first test on UAT (PR `feature/claude-categorization`).                                         |
| 2.2 Claude document reading   | Built, off by default (`feature/claude-document-reading`, builds on 2.1). Needs the owner's key and `FEATURE_DOCUMENTS`.                                                       |
| 2.3 Bank feed (Teller)        | Built, off by default (`feature/bank-feed-teller`, builds on 2.2). Needs a Teller account, certificate, migration `20261212000009` and a sandbox test.                         |
| 2.4 claude.ai connector (MCP) | Built, off by default (`feature/mcp-connector`, builds on 2.3). Needs migrations `20261212000010` and `20261212000011`, secrets and a first try with a real claude.ai account. |

See `docs/claude-features.md` for costs, caps and how to switch on.
