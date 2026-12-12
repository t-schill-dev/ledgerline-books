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
