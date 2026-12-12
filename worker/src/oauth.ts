import { Caller } from './auth';
import { Db } from './db';
import { Env, flag } from './env';
import { HttpError, json } from './errors';
import { pkceChallenge, randomToken, sha256Hex, signToken, verifyToken } from './signing';

const DEFAULT_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_TTL = 600; // seconds the owner has to approve
const CODE_TTL = 60;
const TOKEN_DAYS = 90;

export type Scope = 'read' | 'read_write';

export function assertMcpOn(env: Env): string {
  if (!flag(env.FEATURE_MCP)) throw new HttpError(503, 'feature_off', 'This feature is switched off.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.MCP_SIGNING_SECRET || !env.APP_URL)
    throw new HttpError(503, 'not_configured', 'The connector is not set up yet.');
  return env.MCP_SIGNING_SECRET;
}

function allowedRedirects(env: Env): string[] {
  const list = (env.MCP_ALLOWED_REDIRECTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_REDIRECTS;
}

export function origin(request: Request): string {
  return new URL(request.url).origin;
}

export function protectedResourceMetadata(request: Request) {
  const o = origin(request);
  return { resource: `${o}/mcp`, authorization_servers: [o], bearer_methods_supported: ['header'] };
}

export function authServerMetadata(request: Request) {
  const o = origin(request);
  return {
    issuer: o,
    authorization_endpoint: `${o}/oauth/authorize`,
    token_endpoint: `${o}/oauth/token`,
    registration_endpoint: `${o}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['mcp:read', 'mcp:write'],
  };
}

/**
 * Dynamic client registration. Nothing is stored: every client is the same public client, and the
 * only thing that protects the flow is the redirect allowlist plus PKCE plus the owner's approval.
 */
export async function register(env: Env, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  assertMcpOn(env);
  const uris = Array.isArray(body['redirect_uris']) ? body['redirect_uris'].map(String) : [];
  const allowed = allowedRedirects(env);
  if (!uris.length || !uris.every((u) => allowed.includes(u)))
    throw new HttpError(400, 'invalid_redirect_uri', 'That redirect address is not allowed.');
  return {
    client_id: 'ledgerline-connector',
    client_name: String(body['client_name'] ?? 'Claude').slice(0, 80),
    redirect_uris: uris,
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** claude.ai sends the browser here. We check the request, then send the owner to the Books app. */
export async function authorize(env: Env, request: Request, now: Date): Promise<Response> {
  const secret = assertMcpOn(env);
  const q = new URL(request.url).searchParams;
  const redirect = q.get('redirect_uri') ?? '';
  if (!allowedRedirects(env).includes(redirect))
    throw new HttpError(400, 'invalid_redirect_uri', 'That redirect address is not allowed.');
  const fail = (error: string) => {
    const u = new URL(redirect);
    u.searchParams.set('error', error);
    if (q.get('state')) u.searchParams.set('state', q.get('state')!);
    return Response.redirect(u.toString(), 302);
  };
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type');
  if (!q.get('code_challenge') || q.get('code_challenge_method') !== 'S256') return fail('invalid_request');
  const request_token = await signToken(
    secret,
    'authorize',
    {
      redirect_uri: redirect,
      state: q.get('state') ?? '',
      code_challenge: q.get('code_challenge'),
      scope: q.get('scope') ?? '',
    },
    Math.floor(now.getTime() / 1000) + REQUEST_TTL,
  );
  const app = new URL('/connect-claude', env.APP_URL);
  app.searchParams.set('request', request_token);
  return Response.redirect(app.toString(), 302);
}

/** The Books app calls this with the owner's own sign-in once they press Allow or Cancel. */
export async function approve(
  env: Env,
  userDb: Db,
  caller: Caller,
  now: Date,
  body: Record<string, unknown>,
): Promise<{ redirect: string }> {
  const secret = assertMcpOn(env);
  const nowS = Math.floor(now.getTime() / 1000);
  const req = await verifyToken<{ redirect_uri: string; state: string; code_challenge: string }>(
    secret,
    'authorize',
    String(body['request'] ?? ''),
    nowS,
  );
  if (!req) throw new HttpError(400, 'expired', 'This request has expired. Start again from Claude.');
  const back = new URL(req.redirect_uri);
  if (req.state) back.searchParams.set('state', req.state);
  if (body['deny'] === true) {
    back.searchParams.set('error', 'access_denied');
    return { redirect: back.toString() };
  }
  const businessId = String(body['business_id'] ?? '');
  const scope: Scope = body['scope'] === 'read_write' ? 'read_write' : 'read';
  if (!UUID.test(businessId)) throw new HttpError(400, 'bad_request', 'Choose a business.');
  const owned = await userDb.select<{ id: string }>('businesses', `id=eq.${businessId}&select=id`);
  if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');
  const code = await signToken(
    secret,
    'code',
    {
      sub: caller.userId,
      business_id: businessId,
      scope,
      code_challenge: req.code_challenge,
      redirect_uri: req.redirect_uri,
      nonce: randomToken(12),
    },
    nowS + CODE_TTL,
  );
  back.searchParams.set('code', code);
  return { redirect: back.toString() };
}

/** claude.ai trades the one-time code for an access token. Only a hash of the token is stored. */
export async function token(
  env: Env,
  svc: Db,
  now: Date,
  form: URLSearchParams,
): Promise<{ access_token: string; token_type: 'Bearer'; expires_in: number; scope: string }> {
  const secret = assertMcpOn(env);
  const bad = (m: string) => new HttpError(400, 'invalid_grant', m);
  if (form.get('grant_type') !== 'authorization_code') throw new HttpError(400, 'unsupported_grant_type', 'Unsupported.');
  const code = form.get('code') ?? '';
  const data = await verifyToken<{
    sub: string; business_id: string; scope: Scope; code_challenge: string; redirect_uri: string;
  }>(secret, 'code', code, Math.floor(now.getTime() / 1000));
  if (!data) throw bad('The code is wrong or has expired.');
  if (form.get('redirect_uri') !== data.redirect_uri) throw bad('Redirect address does not match.');
  const verifier = form.get('code_verifier') ?? '';
  if (verifier.length < 43 || verifier.length > 128 || (await pkceChallenge(verifier)) !== data.code_challenge)
    throw bad('The code check failed.');

  const accessToken = `llb_${randomToken(32)}`;
  const expires = new Date(now.getTime() + TOKEN_DAYS * 86_400_000);
  try {
    await svc.insertStrict('mcp_tokens', {
      business_id: data.business_id,
      user_id: data.sub,
      token_hash: await sha256Hex(accessToken),
      // A code can be used once: a second try hits this unique value and fails.
      code_hash: await sha256Hex(code),
      scope: data.scope,
      client_name: 'Claude',
      expires_at: expires.toISOString(),
    });
  } catch {
    throw bad('The code was already used.');
  }
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: TOKEN_DAYS * 86_400,
    scope: data.scope === 'read_write' ? 'mcp:read mcp:write' : 'mcp:read',
  };
}

export function oauthError(e: HttpError): Response {
  return json({ error: e.code, error_description: e.message }, e.status);
}
