import { authenticate, supabaseVerifier, Verifier } from './auth';
import { anthropicClient, ClaudeClient } from './claude';
import { disconnect, enroll, linkToken, syncNow, webhook } from './bankfeed';
import { categorize, Deps } from './categorize';
import { readDocument } from './documents';
import { authenticateMcp, handleRpc } from './mcp';
import { createHubToken, hubRead, isHubRoute } from './hubapi';
import {
  approve,
  authorize,
  authServerMetadata,
  oauthError,
  protectedResourceMetadata,
  register,
  token,
} from './oauth';
import { Db } from './db';
import { Env, flag } from './env';
import { errorResponse, HttpError, json } from './errors';
import { assertFeatureOn, loadSettings, monthlyUsage } from './guard';
import { plaidApi, PlaidApi } from './plaid';

export interface Services {
  verify: Verifier;
  claude: ClaudeClient;
  fetch: typeof fetch;
  plaid: PlaidApi;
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
      if (url.pathname === '/health') return json({ ok: true, ai_enabled: flag(env.AI_ENABLED) }, 200, cors);

      const svc = make(env);
      // Full-access database client, used only by the bank feed (the webhook has no signed-in user).
      const serviceDb = () => {
        if (!env.SUPABASE_SERVICE_ROLE_KEY)
          throw new HttpError(503, 'not_configured', 'The bank feed is not set up yet.');
        return new Db(env, env.SUPABASE_SERVICE_ROLE_KEY, svc.fetch, env.SUPABASE_SERVICE_ROLE_KEY);
      };
      const bank = { plaid: svc.plaid, now: svc.now };

      if (url.pathname === '/webhooks/plaid' && request.method === 'POST') {
        const raw = await request.text();
        if (raw.length > 1_000_000) throw new HttpError(413, 'too_big', 'Too big.');
        const out = await webhook(env, serviceDb(), bank, raw, request.headers.get('plaid-verification'));
        return json(out, 200, cors);
      }

      // ---- The TRTS hub reads the books with a read-only token. Off unless FEATURE_HUB_API.
      if (isHubRoute(url.pathname)) {
        if (request.method !== 'GET')
          return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405, { allow: 'GET' });
        return json(await hubRead(env, serviceDb(), request, svc.now()), 200, { 'cache-control': 'no-store' });
      }

      // ---- claude.ai connector (OAuth 2.1 with PKCE, then JSON-RPC over HTTP). Off unless FEATURE_MCP.
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource') && request.method === 'GET')
        return json(protectedResourceMetadata(request), 200, cors);
      if (url.pathname === '/.well-known/oauth-authorization-server' && request.method === 'GET')
        return json(authServerMetadata(request), 200, cors);
      if (url.pathname === '/oauth/register' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        try {
          return json(await register(env, body), 201, cors);
        } catch (e) {
          if (e instanceof HttpError) return oauthError(e);
          throw e;
        }
      }
      if (url.pathname === '/oauth/authorize' && request.method === 'GET')
        return await authorize(env, request, svc.now());
      if (url.pathname === '/oauth/token' && request.method === 'POST') {
        try {
          const form = new URLSearchParams(await request.text());
          return json(await token(env, serviceDb(), svc.now(), form), 200, cors);
        } catch (e) {
          if (e instanceof HttpError) return oauthError(e);
          throw e;
        }
      }
      if (url.pathname === '/mcp') {
        if (request.method !== 'POST')
          return json({ error: { code: 'method_not_allowed', message: 'Use POST.' } }, 405, {
            allow: 'POST',
          });
        const db2 = serviceDb();
        let session;
        try {
          session = await authenticateMcp(env, db2, request, svc.now());
        } catch (e) {
          if (e instanceof HttpError && e.status === 401)
            return json({ error: { code: e.code, message: e.message } }, 401, {
              'www-authenticate': `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
            });
          throw e;
        }
        const payload = await request.json().catch(() => null);
        if (!payload) return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
        const batch = Array.isArray(payload);
        const replies = [];
        for (const m of batch ? payload : [payload]) {
          const r = await handleRpc(env, db2, session, m, svc.now());
          if (r) replies.push(r);
        }
        if (!replies.length) return new Response(null, { status: 202 });
        return json(batch ? replies : replies[0], 200);
      }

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
            bank_feed: flag(env.FEATURE_BANK_FEED),
            mcp: flag(env.FEATURE_MCP),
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
      if (url.pathname === '/oauth/approve' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await approve(env, db, caller, svc.now(), body), 200, cors);
      }
      if (url.pathname === '/v1/bank/link-token' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(
          await linkToken(env, db, serviceDb(), bank, caller, body, `${url.origin}/webhooks/plaid`),
          200,
          cors,
        );
      }
      if (url.pathname === '/v1/hub/token' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(
          await createHubToken(env, db, serviceDb(), caller, svc.now(), body),
          200,
          { ...cors, 'cache-control': 'no-store' },
        );
      }
      if (url.pathname === '/v1/bank/enroll' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await enroll(env, db, serviceDb(), bank, caller, body), 200, cors);
      }
      if (url.pathname === '/v1/bank/sync' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await syncNow(env, db, serviceDb(), bank, body), 200, cors);
      }
      if (url.pathname === '/v1/bank/disconnect' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(await disconnect(env, db, serviceDb(), body), 200, cors);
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
  plaid: plaidApi(env),
  now: () => new Date(),
}));

export default { fetch: handler } satisfies ExportedHandler<Env>;
