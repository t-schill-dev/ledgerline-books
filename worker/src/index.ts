import { authenticate, supabaseVerifier, Verifier } from './auth';
import { anthropicClient, ClaudeClient } from './claude';
import { categorize, Deps } from './categorize';
import { readDocument } from './documents';
import { Db } from './db';
import { Env, flag } from './env';
import { errorResponse, HttpError, json } from './errors';
import { assertFeatureOn, loadSettings, monthlyUsage } from './guard';

export interface Services {
  verify: Verifier;
  claude: ClaudeClient;
  fetch: typeof fetch;
  now: () => Date;
}

function corsHeaders(env: Env, request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '600',
    vary: 'origin',
  };
}

/** Builds the request handler. Tests pass fakes; production uses the defaults below. */
export function createHandler(make: (env: Env) => Services) {
  return async (request: Request, env: Env): Promise<Response> => {
    const cors = corsHeaders(env, request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health')
        return json({ ok: true, ai_enabled: flag(env.AI_ENABLED) }, 200, cors);

      const svc = make(env);
      const caller = await authenticate(request, svc.verify);
      const db = new Db(env, caller.token, svc.fetch);
      const deps: Deps = { claude: svc.claude, now: svc.now };

      if (url.pathname === '/v1/usage' && request.method === 'GET') {
        // Shown in Settings. Reads only; never calls Claude.
        const businessId = url.searchParams.get('business_id') ?? '';
        const master = flag(env.AI_ENABLED);
        if (!master) return json({ available: false }, 200, cors);
        if (!env.SUPABASE_URL) throw new HttpError(503, 'not_configured', 'The AI service is not set up yet.');
        const owned = await db.select<{ id: string }>(
          'businesses',
          `id=eq.${encodeURIComponent(businessId)}&select=id`,
        );
        if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');
        const rows = await db.select<{ ai_enabled: boolean; monthly_cap_cents: number }>(
          'ai_settings',
          `business_id=eq.${encodeURIComponent(businessId)}&select=ai_enabled,monthly_cap_cents`,
        );
        const cap = rows[0]?.monthly_cap_cents ?? 0;
        const usage = await monthlyUsage(db, businessId, svc.now(), cap);
        return json(
          {
            available: true,
            categorize: flag(env.FEATURE_CATEGORIZE),
            documents: flag(env.FEATURE_DOCUMENTS),
            spent_cents: usage.spentCents,
            cap_cents: cap,
          },
          200,
          cors,
        );
      }

      if (url.pathname === '/v1/categorize' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await categorize(env, db, deps, caller, body), 200, cors);
      }
      if (url.pathname === '/v1/documents/read' && request.method === 'POST') {
        // Documents are large; refuse early on the declared size.
        if (Number(request.headers.get('content-length') ?? 0) > 15_000_000)
          throw new HttpError(413, 'too_big', 'That file is too big.');
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await readDocument(env, db, deps, caller, body), 200, cors);
      }
      throw new HttpError(404, 'not_found', 'Not found.');
    } catch (e) {
      return errorResponse(e, cors);
    }
  };
}

// Re-exported so other features can share the same switches and settings checks.
export { assertFeatureOn, loadSettings };

const handler = createHandler((env) => ({
  verify: supabaseVerifier(env),
  claude: anthropicClient(env.ANTHROPIC_API_KEY ?? ''),
  fetch,
  now: () => new Date(),
}));

export default { fetch: handler } satisfies ExportedHandler<Env>;
