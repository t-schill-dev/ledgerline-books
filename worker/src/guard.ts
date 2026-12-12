import { Db } from './db';
import { Env, flag, intSetting } from './env';
import { HttpError } from './errors';
import { costNano, NANO_PER_CENT, nanoToCentsCeil } from './pricing';

export type Feature = 'FEATURE_CATEGORIZE' | 'FEATURE_DOCUMENTS';

export interface AiSettings {
  ai_enabled: boolean;
  monthly_cap_cents: number;
}

interface UsageRow {
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
}

export interface Usage {
  spentNano: number;
  spentCents: number;
  capCents: number;
}

/** First moment of the current month, UTC. Spending resets then. */
export function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export function assertFeatureOn(env: Env, feature: Feature): void {
  if (!flag(env.AI_ENABLED) || !flag(env[feature]))
    throw new HttpError(503, 'feature_off', 'This feature is switched off.');
  if (!env.ANTHROPIC_API_KEY || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY)
    throw new HttpError(503, 'not_configured', 'The AI service is not set up yet.');
}

/** The business's own AI switch and monthly cap. A business with no row has AI off. */
export async function loadSettings(db: Db, businessId: string): Promise<AiSettings> {
  // Row-level security returns nothing for a business the caller does not own.
  const owned = await db.select<{ id: string }>(
    'businesses',
    `id=eq.${encodeURIComponent(businessId)}&select=id`,
  );
  if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');
  const rows = await db.select<AiSettings>(
    'ai_settings',
    `business_id=eq.${encodeURIComponent(businessId)}&select=ai_enabled,monthly_cap_cents`,
  );
  const s = rows[0];
  if (!s || !s.ai_enabled)
    throw new HttpError(403, 'ai_off', 'Turn on Claude help in Settings first.');
  return s;
}

export async function monthlyUsage(
  db: Db,
  businessId: string,
  now: Date,
  capCents: number,
): Promise<Usage> {
  const rows = await db.select<UsageRow>(
    'ai_interactions',
    `business_id=eq.${encodeURIComponent(businessId)}&created_at=gte.${monthStart(now)}&select=model,input_tokens,output_tokens&limit=10000`,
  );
  const spentNano = rows.reduce(
    (sum, r) => sum + costNano(r.model, r.input_tokens ?? 0, r.output_tokens ?? 0),
    0,
  );
  return { spentNano, spentCents: nanoToCentsCeil(spentNano), capCents };
}

export async function assertWithinRate(
  db: Db,
  env: Env,
  businessId: string,
  now: Date,
): Promise<void> {
  const limit = intSetting(env.RATE_LIMIT_PER_MINUTE, 6);
  const since = new Date(now.getTime() - 60_000).toISOString();
  const recent = await db.count(
    'ai_interactions',
    `business_id=eq.${encodeURIComponent(businessId)}&created_at=gte.${since}`,
  );
  if (recent >= limit)
    throw new HttpError(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
}

/**
 * Stops a call that could take spending past the monthly cap. The worst case counts every
 * allowed output token, so the cap is never overshot by more than a rounding error.
 */
export function assertWithinCap(
  usage: Usage,
  model: string,
  estimatedInputTokens: number,
  maxOutputTokens: number,
): void {
  const worst = costNano(model, estimatedInputTokens, maxOutputTokens);
  if (usage.spentNano + worst > usage.capCents * NANO_PER_CENT)
    throw new HttpError(
      402,
      'cap_reached',
      `This month's Claude limit ($${(usage.capCents / 100).toFixed(2)}) is reached. You can raise it in Settings.`,
    );
}

export interface LogEntry {
  business_id: string;
  channel: 'in_app' | 'mcp';
  model: string | null;
  tool_name: string;
  request_summary: string;
  records_changed?: string[];
  approved_by_user?: boolean | null;
  input_tokens: number;
  output_tokens: number;
}

export async function logInteraction(db: Db, entry: LogEntry): Promise<void> {
  await db.insert('ai_interactions', { records_changed: [], approved_by_user: null, ...entry });
}

/** The checks every paid call goes through, in order. Returns what the caller needs next. */
export async function startCall(
  env: Env,
  db: Db,
  feature: Feature,
  businessId: string,
  now: Date,
): Promise<{ settings: AiSettings; usage: Usage }> {
  assertFeatureOn(env, feature);
  const settings = await loadSettings(db, businessId);
  await assertWithinRate(db, env, businessId, now);
  const usage = await monthlyUsage(db, businessId, now, settings.monthly_cap_cents);
  return { settings, usage };
}
