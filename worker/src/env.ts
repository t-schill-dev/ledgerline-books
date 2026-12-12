export interface Env {
  // Secrets (set by the owner in Cloudflare; never in this repository)
  ANTHROPIC_API_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  /** Only for projects that still sign tokens with the legacy shared secret. */
  SUPABASE_JWT_SECRET?: string;
  // Plain settings (wrangler.jsonc "vars")
  AI_ENABLED?: string;
  FEATURE_CATEGORIZE?: string;
  FEATURE_DOCUMENTS?: string;
  FEATURE_BANK_FEED?: string;
  /** sandbox, development or production. Anything but sandbox needs the TELLER_MTLS binding. */
  TELLER_ENVIRONMENT?: string;
  /** Teller signing secret for webhooks (secret). */
  TELLER_WEBHOOK_SECRET?: string;
  /** 32 random bytes, base64. Encrypts bank access tokens before they are stored (secret). */
  TELLER_TOKEN_KEY?: string;
  /** Needed by the webhook, which has no signed-in user, and to store encrypted tokens (secret). */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Client certificate binding for Teller's mutual TLS (see docs/claude-features.md). */
  TELLER_MTLS?: { fetch: typeof fetch };
  BANK_FIRST_SYNC_DAYS?: string;
  FEATURE_MCP?: string;
  /** Random secret that signs sign-in requests and one-time codes for the connector (secret). */
  MCP_SIGNING_SECRET?: string;
  /** Address of the Books app (where the owner approves a connection), e.g. https://books.example.com */
  APP_URL?: string;
  /** Comma separated redirect addresses the connector may use. Defaults to claude.ai's. */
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
