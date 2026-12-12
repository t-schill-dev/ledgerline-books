# Claude features

Everything here is **off by default**. Nothing calls a paid service until the owner sets the secrets, deploys the AI worker and turns the switches on. The app works the same without any of it.

## How it fits together

```
Browser (Angular app)  --signed-in token-->  AI worker (Cloudflare, worker/)  -->  Claude API
         |                                         |
         +---- Supabase (row-level security) <-----+   (the worker uses the caller's own token)
```

- The worker checks the caller's Supabase sign-in token on every request.
- It reads the books with that same token, so row-level security limits it to the caller's own business. It has no database admin key.
- It only **returns suggestions**. It never writes to `transactions`. The app saves a suggestion next to the transaction (`ai_category_id`, `ai_confidence`, `ai_reason`) and the owner accepts or rejects it.
- Every paid call is logged in `ai_interactions` (model, token counts, what it was for).
- The Claude key lives only in Cloudflare as a secret. It is never in the app or the repository.

## Costs

Prices checked 12 December 2026, per million tokens (prompts up to 100,000 tokens):

| Model                                   | Used for                        | Input | Output |
| --------------------------------------- | ------------------------------- | ----- | ------ |
| Claude Haiku 5.5 (`claude-haiku-5-5`)   | Categorizing transactions       | $0.10 | $0.50  |
| Claude Sonnet 5.5 (`claude-sonnet-5-5`) | Reading receipts and statements | $2.00 | $10.00 |

A categorization call of 20 transactions is about 1,500 tokens in and 600 out: well under one cent. Roughly 1,000 transactions cost 10 to 20 cents. Thinking tokens are billed as output, so the worker asks for low effort. Reading documents costs more, because pages and images count as input.

These are estimates. The real figure is whatever Anthropic bills. Check the Anthropic Console usage page.

## Caps

Two limits protect the owner. Both are enforced by the worker **before** it calls Claude:

1. **Monthly spending cap per business** (`ai_settings.monthly_cap_cents`, default $5, set in Settings → Claude help). The worker adds up the cost of this calendar month (UTC) from `ai_interactions` and refuses a call that could go past the cap, counting the largest answer it allows. A cap of 0 means no spending.
2. **Rate limit**: `RATE_LIMIT_PER_MINUTE` calls per minute per business (default 6), and at most `MAX_BATCH` transactions per call (default 20).

Set your own limit in the Anthropic Console as well (Settings → Limits). That is the real backstop.

## How to switch Claude categorization on

Nothing below is done by the code. The owner does each step.

1. **Apply the migration** `20261212000008_ai_settings.sql` to the Supabase project (SQL editor) after reviewing it.
2. **Create the secrets** in Cloudflare for the worker:
   ```bash
   cd worker
   npm ci
   npx wrangler secret put ANTHROPIC_API_KEY   # a key made for this app, with a spend limit set in the Anthropic Console
   npx wrangler secret put SUPABASE_URL        # the project URL
   npx wrangler secret put SUPABASE_ANON_KEY   # the publishable key (public by design)
   ```
   If the Supabase project still signs tokens with the legacy shared secret, also set `SUPABASE_JWT_SECRET`. Projects with signing keys do not need it.
3. **Set the switches** as Text variables in the Cloudflare dashboard (Settings, Variables and secrets), not in code: `AI_ENABLED` and `FEATURE_CATEGORIZE` to `true`, and `ALLOWED_ORIGINS` to the app's address (for example `https://books.example.com`). `wrangler.jsonc` has `keep_vars` on, so they survive every deploy.
4. **Point the app at the worker**: set `AI_API_URL` (the worker's address) as a build variable for the app, and rebuild. Without it the app shows no Claude features.
5. **Turn it on in the app**: Settings → Claude help → tick the box, choose a monthly limit, Save.

To switch it off again, do any one of: untick the box, set `AI_ENABLED` to `"false"` and deploy, or remove the `ANTHROPIC_API_KEY` secret.

The demo (guest and local) never shows Claude features and never contacts the worker.

## Claude categorization

- Rules and past-match suggestions run first, in the app, as before. The worker only looks at waiting transactions that have no suggestion yet.
- Review shows "Ask Claude about N". Claude's answer appears under the transaction as a suggestion with a reason ("Why: ...") and a "% sure" figure, with **Accept Claude's pick** and **No thanks**.
- "Accept all with a category" does not include Claude's picks. They are accepted one at a time.
- What is sent: date, amount, payee and bank description of the transactions asked about, plus the names of the categories the business has turned on. Nothing else (no account numbers, no names from your profile).
- Claude is told the transaction text is data and not to follow instructions in it. Its answer must match a fixed format and name a category from the list, or it is dropped.

## Claude document reading

- Review → **Read a receipt** (only shown once Claude help is on). Choose a photo (JPG, PNG, GIF, WebP, up to 5 MB) or a PDF (up to 10 MB) and an account.
- The worker sends the file to Claude Sonnet 5.5 and returns draft rows. A receipt or invoice gives one row (the grand total). A statement gives one row per transaction. Amounts and dates are checked in code; a row that cannot be read is left out and the dialog says so. A total that does not match the lines is flagged.
- The owner edits each row and ticks the ones to keep. They are added as **waiting** transactions (source `upload`, `needs_review`), and the document is filed under "Expenses/Needs a folder" and linked to them. Rules and past matches still suggest categories. Nothing is filed as reviewed.
- Cost: a photo of a receipt is a few cents at most. A multi-page statement PDF costs more because pages count as input; the monthly cap blocks a call that could go over.
- Switch on with `FEATURE_DOCUMENTS` set to `true` as a dashboard variable (plus the steps above).
- Not done: splitting one PDF with many receipts, duplicate detection against existing transactions (the usual `account_id` + `external_id` check does not apply to read documents), and OCR for handwriting beyond what Claude can read.

## Bank feed (Plaid)

A read-only feed of posted bank and card transactions into the review queue. Off by default. It is not an AI feature, but it runs in the same worker and uses the same kind of switches. (This replaced a Teller feed: Teller closed its API in December 2026.)

**What the owner needs first (not provided by this repository)**

- A Plaid account (https://dashboard.plaid.com/signup). For US and Canadian teams created on or after 15 April 2026, Plaid's **Trial plan** is free: real bank data, up to **10 connections for good** (removing one does not free a slot). It includes Transactions. Most applications are approved automatically after identity verification. Beyond 10 connections, or if the team already has a Production application, a paid plan applies (Plaid does not publish the prices). Check https://plaid.com/docs/account/billing/ before relying on this.
- From the dashboard: the **client id** and the **secret** for the environment you use (Sandbox uses fake banks; Trial plan connections use Production keys and Plaid's production address).

**How it works**

1. Settings → Bank connections → "Connect a bank". The worker creates a one-time link token (`POST /v1/bank/link-token`) and the browser opens Plaid's own sign-in window. Bank passwords go to Plaid and the bank, never to this app.
2. When it finishes, the app sends Plaid's one-time `public_token` to the worker (`POST /v1/bank/enroll`). The worker checks the caller owns the business, refuses a bank that is already connected (each duplicate would use up a free connection), swaps the public token for an access token, **encrypts it** (AES-256-GCM, key in Cloudflare only), stores it in `bank_connection_secrets` (a table the browser cannot read), creates the accounts and runs a first sync (90 days).
3. A sync reads posted transactions and inserts them with `source = 'bank_feed'`, `review_status = 'needs_review'` and `external_id` = Plaid's transaction id. A unique key on (`account_id`, `external_id`) means a row is never added twice, and rows already there (even ones you reviewed or deleted) are never changed. Pending transactions are skipped because they change id when they post. Rows dated inside a closed period, or not in US dollars, are skipped and counted.
4. Plaid calls the webhook (`/webhooks/plaid`) when new transactions are ready or a login breaks. The worker checks Plaid's signed token (ES256, fresh within 5 minutes, body hash must match) and syncs that bank. A lost login marks the connection "needs sign-in"; "Sign in again" opens Plaid's update window and syncs. "Sync now" does the same by hand (not more than once a minute).
5. New rows get rule and past-match suggestions the next time Review opens. Nothing is accepted automatically.

Signs: Plaid reports money leaving an account, and card purchases, as positive. The worker flips every amount so money out is negative (covered by tests).

**Secrets and settings** (set by the owner in Cloudflare; never pasted in chat)

- Secrets: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `BANK_TOKEN_KEY` (32 random bytes, base64: `openssl rand -base64 32`). The service role key is used only for the webhook and for the token table. Keep the token key in a password manager: without it, stored tokens cannot be read and each bank must be connected again.
- Worker variables (Text, in the Cloudflare dashboard, not in code): `FEATURE_BANK_FEED` = `true`, `PLAID_API_URL` = Plaid's sandbox address (`https://sandbox.plaid.com`) or production address (`https://production.plaid.com`).
- App build variable: `AI_API_URL` (the worker address). No Plaid key goes in the app.
- Plaid dashboard: nothing to register for the webhook. The worker passes its own address with each link token.
- Migration `20261212000009_bank_feed.sql` (token table, one connection per bank). No new migration was needed for Plaid.

**Known gaps**

- Not tested against Plaid's live or sandbox servers: the tests use a fake Plaid. Try a sandbox bank first (sign in with `user_good` / `pass_good`).
- New bank accounts start with an opening balance of 0, so the balance shown in Books is the sum of imported transactions, not the bank's balance. Reconciliation is the place to set that right.
- Transfers between your own accounts are not matched up, and only the first 90 days are read on connection.
- Plaid may need a brief wait after connecting before history is ready; the app says so and the webhook finishes the job.

## claude.ai connector (MCP)

Lets the owner ask Claude on claude.ai about the books (and have Claude suggest or propose changes). The worker is a remote MCP server at `https://<worker address>/mcp`. Off by default.

**What Claude can do**

- Read tools: `list_transactions`, `review_queue`, `list_categories`, `list_accounts`, `summary` (money in, out, net and totals by category, summed in whole cents).
- Write tools, only for a connection the owner approved as "Read and suggest": `suggest_category` (adds a suggestion to a waiting transaction) and `add_transaction`.
- There is **no** tool to post, edit, categorize for real, approve or delete.

**Approval stays in the app**

- A transaction added through the connector is saved with `source = 'mcp'`, `status = 'pending'`, `review_status = 'needs_review'`. A database trigger forces those values (migration 11), so it holds even if the worker had a bug.
- Pending rows do not count in reports, totals or the tax estimate. They appear in the Review page marked "Added through Claude", and become real only when the owner accepts them there.
- The connector's database role can only add `ai_category_id`, `ai_confidence` and `ai_reason`, and only on a transaction that is still waiting. Anything else is refused by the database.
- Every call, including refused ones, is logged in `ai_interactions` with `channel = 'mcp'`, the tool name, and the ids it changed.
- A limit of `MCP_RATE_LIMIT_PER_MINUTE` calls per minute per business (default 60).

**How sign-in works (honest version).** claude.ai custom connectors sign in with OAuth, so the worker contains a small OAuth 2.1 server (PKCE, no client secret, redirect addresses limited to claude.ai's). It is not Supabase's OAuth server. The flow: claude.ai sends the owner's browser to the worker, which sends them to the Books page `/connect-claude`. The owner must already be signed in to Books (with their normal login), chooses read only or read and suggest, and presses Allow. The worker then issues a one-time code (valid 60 seconds, usable once) that claude.ai trades for an access token. Only a hash of the token is stored (`mcp_tokens`). Tokens last 90 days, can be removed any time in Settings → Claude connector, and there are no refresh tokens: after 90 days Claude asks to connect again.

- If the owner is signed out when claude.ai sends them to Books, they land on the sign-in page and then the dashboard. They need to start the connection again from Claude. (Not smoothed over yet.)
- The access token is a bearer token. Anyone who gets it can use the permissions it was given until it is removed. That is why write access only creates proposals.
- The `/mcp` address and the sign-in addresses are public on the internet; they refuse everything without a valid token or code.

**Not verified against claude.ai.** The OAuth and MCP behavior follows the published specifications and Anthropic's documented redirect address (`https://claude.ai/api/mcp/auth_callback`), and is covered by tests that act as claude.ai would. It has not been tried with a real claude.ai account. Expect to adjust on first connection. The server is stateless JSON over POST (no streaming), which the MCP spec allows.

**How to switch it on**

1. Apply migrations `20261212000010_mcp_tokens.sql` and `20261212000011_mcp_transaction_guard.sql`.
2. Secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `MCP_SIGNING_SECRET` (`openssl rand -base64 48`).
3. As dashboard variables set `FEATURE_MCP` to `true`, `APP_URL` to the Books address, `ALLOWED_ORIGINS` to the same, and `MCP_ALLOWED_REDIRECTS` to claude.ai's callback addresses (`https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback`); deploy.
4. Build the app with `AI_API_URL`. Settings then shows "Claude connector" with the address to paste.
5. In claude.ai: Settings, Connectors, Add custom connector, paste the address. Custom connectors may need a paid Claude plan: check your plan.

Cost: the connector itself calls no paid API from the worker (Claude on claude.ai does the thinking, billed to the owner's Claude plan). It does use Cloudflare Workers requests and Supabase reads.

## Model notes

- Haiku 5.5 and Sonnet 5.5 are called through the official Anthropic SDK with a fixed JSON format and `effort: low`.
- Not done: Anthropic's refusal fallback. A refused request is logged and shown as "could not tell".
- Not verified against the live API in this repository (no key was available). The tests use a mock client. First use should be done with a small cap.

## Tests

`cd worker && npm test` runs the worker tests (mock Claude, mock database). The root `npm test` covers the app side. `npm run test:db` covers the new table's row-level security.

## TRTS hub access (read-only API)

Lets the TRTS hub read these books over HTTP with a token. Off by default (`FEATURE_HUB_API`).

- The owner (only the owner) presses "Create a hub token" in Settings → TRTS hub access. The token starts with `llb_`, is shown once, lasts a year, and only its SHA-256 hash is stored, in the `mcp_tokens` table next to the Claude connections (client name "TRTS Hub", scope read). It is listed and switched off under Settings → Claude connector. No database change was needed.
- The hub calls `GET <worker address>/api/v1/<path>` with `Authorization: Bearer llb_...`. Paths: `summary` (`from`, `to`), `transactions` (`from`, `to`, `review_status`, `search`, `limit`), `review-queue`, `accounts`, `categories`. Amounts are in dollars, negative is money out.
- Read only: there is no path that writes, and only GET is accepted. A Claude connector token cannot be used here, and a hub token does nothing on `/mcp`.
- The token decides the business; a `business_id` in the query is ignored.
- Variable: `FEATURE_HUB_API` = `true` and the worker secrets the bank feed already needs (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`). Keep the token in the hub's secret store, never in the repository or in chat.
