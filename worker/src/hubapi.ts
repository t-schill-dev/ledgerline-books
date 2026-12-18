import { Caller } from './auth';
import { Db } from './db';
import { Env, flag } from './env';
import { HttpError } from './errors';
import { runReadTool } from './mcp';
import { randomToken, sha256Hex } from './signing';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HUB_NAME = 'TRTS Hub';
const TOKEN_DAYS = 365;

/** The only things the hub can read, and the read-only tool each one runs. */
const ROUTES: Record<string, string> = {
  '/api/v1/transactions': 'list_transactions',
  '/api/v1/review-queue': 'review_queue',
  '/api/v1/categories': 'list_categories',
  '/api/v1/accounts': 'list_accounts',
  '/api/v1/summary': 'summary',
};

export const isHubRoute = (path: string): boolean => path in ROUTES;

export function assertHubApiOn(env: Env): void {
  if (!flag(env.FEATURE_HUB_API)) throw new HttpError(503, 'feature_off', 'This feature is switched off.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
    throw new HttpError(503, 'not_configured', 'The hub connection is not set up yet.');
}

/**
 * The owner makes a read-only token for the hub in Settings. It is shown once; only its hash is
 * stored, in the same table as the Claude connections, so it is listed and revoked there too.
 */
export async function createHubToken(
  env: Env,
  userDb: Db,
  svc: Db,
  caller: Caller,
  now: Date,
  body: Record<string, unknown>,
): Promise<{ token: string; expires_at: string }> {
  assertHubApiOn(env);
  const businessId = String(body['business_id'] ?? '');
  // An optional label so several tokens can be told apart (hub QA, hub prod, local).
  const label = String(body['name'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!UUID.test(businessId)) throw new HttpError(400, 'bad_request', 'Choose a business first.');
  // Only the owner of the books can hand out access to them.
  const owned = await userDb.select<{ id: string }>(
    'businesses',
    `id=eq.${businessId}&owner_id=eq.${caller.userId}&select=id`,
  );
  if (!owned.length) throw new HttpError(403, 'forbidden', 'Only the owner can create hub access.');
  const token = `llb_${randomToken(32)}`;
  const expires = new Date(now.getTime() + TOKEN_DAYS * 86_400_000).toISOString();
  await svc.insertStrict('mcp_tokens', {
    business_id: businessId,
    user_id: caller.userId,
    token_hash: await sha256Hex(token),
    code_hash: await sha256Hex(`hub:${randomToken(16)}`),
    scope: 'read',
    client_name: label ? `${HUB_NAME}: ${label}` : HUB_NAME,
    expires_at: expires,
  });
  return { token, expires_at: expires };
}

/** GET /api/v1/...: read-only books data for the hub, with "Authorization: Bearer llb_...". */
export async function hubRead(env: Env, svc: Db, request: Request, now: Date): Promise<unknown> {
  assertHubApiOn(env);
  const url = new URL(request.url);
  const unauthorized = () => new HttpError(401, 'unauthorized', 'A valid hub token is needed.');
  const header = request.headers.get('authorization') ?? '';
  const raw = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!raw.startsWith('llb_')) throw unauthorized();
  const [row] = await svc.select<{ id: string; business_id: string; user_id: string }>(
    'mcp_tokens',
    `token_hash=eq.${await sha256Hex(raw)}&client_name=like.${encodeURIComponent(HUB_NAME)}*&scope=eq.read&revoked_at=is.null&expires_at=gt.${now.toISOString()}&select=id,business_id,user_id`,
  );
  if (!row) throw unauthorized();
  await svc.patch('mcp_tokens', `id=eq.${row.id}`, { last_used_at: now.toISOString() }).catch(() => undefined);
  const args: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) if (k !== 'business_id') args[k] = k === 'limit' ? Number(v) : v;
  return runReadTool(
    svc,
    { tokenId: row.id, businessId: row.business_id, userId: row.user_id, scope: 'read' },
    ROUTES[url.pathname]!,
    args,
    now,
  );
}
