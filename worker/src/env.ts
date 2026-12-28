export interface Env {
  // Secrets (set by the owner in Cloudflare; never in this repository)
  ANTHROPIC_API_KEY?: string;
  SUPABASE_URL?: string;
  /** Database schema to read and write. Empty = production ("public"); the QA Worker sets "test". */
  SUPABASE_SCHEMA?: string;
  SUPABASE_ANON_KEY?: string;
  /** Only for projects that still sign tokens with the legacy shared secret. */
  SUPABASE_JWT_SECRET?: string;
  // Plain settings (wrangler.jsonc "vars")
  AI_ENABLED?: string;
  FEATURE_CATEGORIZE?: string;
  FEATURE_DOCUMENTS?: string;
  FEATURE_BANK_FEED?: string;
  /** Plaid keys from the Plaid dashboard (secrets). */
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  /** Plaid's address: the sandbox one for fake banks, the production one for real banks. */
  PLAID_API_URL?: string;
  /** 32 random bytes, base64. Encrypts bank access tokens before they are stored (secret). */
  BANK_TOKEN_KEY?: string;
  /** Needed by the webhook, which has no signed-in user, and to store encrypted tokens (secret). */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  BANK_FIRST_SYNC_DAYS?: string;
  /** Address Plaid sends the owner back to after an OAuth bank (Chase, Bank of America). Must also be allowed in the Plaid dashboard. Empty = not sent. */
  PLAID_REDIRECT_URI?: string;
  FEATURE_MCP?: string;
  /** Lets the TRTS hub read the books over HTTP with a token the owner makes. Off by default. */
  FEATURE_HUB_API?: string;
  /** Random secret that signs sign-in requests and one-time codes for the connector (secret). */
  MCP_SIGNING_SECRET?: string;
  /** Address of the Books app (where the owner approves a connection), e.g. https://books.example.com */
  APP_URL?: string;
  /** Comma separated redirect addresses the connector may use. Empty allows none (claude.ai's are https://claude.ai/api/mcp/auth_callback and https://claude.com/api/mcp/auth_callback). */
  MCP_ALLOWED_REDIRECTS?: string;
  MCP_RATE_LIMIT_PER_MINUTE?: string;
  ALLOWED_ORIGINS?: string;
  RATE_LIMIT_PER_MINUTE?: string;
  MAX_BATCH?: string;
}

export function flag(value: string | undefined): boolean {
  return (value ?? '').trim().toLowerCase() === 'true';
}

export function intSetting(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
