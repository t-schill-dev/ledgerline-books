import { describe, expect, it } from 'vitest';
import { summarize } from '../src/mcp';
import { pkceChallenge, sha256Hex } from '../src/signing';
import { Env } from '../src/env';
import { bankApp, ENV_BANK, fakePlaid, MemoryDb } from './bankfake';

const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_BIZ = 'aaaaaaaa-0000-4000-8000-000000000002';
const ACCT = 'bbbbbbbb-0000-4000-8000-000000000001';
const CAT = 'cccccccc-0000-4000-8000-000000000001';
const T1 = 'dddddddd-0000-4000-8000-000000000001';
const T_REVIEWED = 'dddddddd-0000-4000-8000-000000000002';
const T_OTHER = 'dddddddd-0000-4000-8000-000000000003';
const NOW = new Date('2026-12-12T12:00:00Z');
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const ENV = {
  ...ENV_BANK,
  FEATURE_MCP: 'true',
  MCP_ALLOWED_REDIRECTS: 'https://claude.ai/api/mcp/auth_callback',
  APP_URL: 'https://books.example.test',
  MCP_SIGNING_SECRET: 'a-long-random-signing-secret-for-tests',
  MCP_RATE_LIMIT_PER_MINUTE: '5',
};

function setup(env: Env = ENV) {
  const db = new MemoryDb();
  db.tables['businesses']!.push({ id: BIZ, books_closed_through: '2026-01-31' }, { id: OTHER_BIZ, books_closed_through: null });
  db.tables['accounts']!.push({ id: ACCT, business_id: BIZ, name: 'Checking', type: 'checking', is_active: true });
  db.tables['categories']!.push({ id: CAT, business_id: null, name: 'Supplies', kind: 'expense', code: 'supplies', is_active: true });
  const txn = (id: string, extra: Record<string, unknown>) => ({
    id, business_id: BIZ, account_id: ACCT, txn_date: '2026-12-01', amount: -10, payee_name: 'Staples',
    description_raw: 'STAPLES', category_id: null, review_status: 'needs_review', status: 'posted',
    source: 'bank_feed', deleted_at: null, created_at: 'x', ...extra,
  });
  db.tables['transactions']!.push(
    txn(T1, {}),
    txn(T_REVIEWED, { review_status: 'reviewed', category_id: CAT, amount: 100.1 }),
    txn(T_OTHER, { business_id: OTHER_BIZ }),
  );
  const plaid = fakePlaid({ accounts: [], txns: [] });
  return { db, app: bankApp(env, db, plaid.api, NOW) };
}
type App = ReturnType<typeof setup>['app'];

const form = (o: Record<string, string>) => ({
  method: 'POST',
  body: new URLSearchParams(o).toString(),
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
});
const jpost = (body: unknown, token?: string) => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
});

/** Runs the whole sign-in the way claude.ai and the owner would. Returns the access token. */
async function connect(app: App, scope: 'read' | 'read_write', verifier = 'v'.repeat(50)): Promise<string> {
  const challenge = await pkceChallenge(verifier);
  const auth = await app(
    `/oauth/authorize?response_type=code&client_id=ledgerline-connector&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`,
  );
  expect(auth.status).toBe(302);
  const appUrl = new URL(auth.headers.get('location')!);
  expect(appUrl.origin + appUrl.pathname).toBe('https://books.example.test/connect-claude');
  const approved = await (
    await app('/oauth/approve', jpost({ request: appUrl.searchParams.get('request'), business_id: BIZ, scope }, 'good-token'))
  ).json();
  const back = new URL(approved.redirect);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get('state')).toBe('xyz');
  const res = await app('/oauth/token', form({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, code_verifier: verifier, redirect_uri: REDIRECT }));
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

const rpc = (app: App, token: string, method: string, params?: unknown, notification = false) =>
  app('/mcp', jpost({ jsonrpc: '2.0', ...(notification ? {} : { id: 1 }), method, params }, token));
const call = async (app: App, token: string, name: string, args: unknown = {}) => {
  const body = await (await rpc(app, token, 'tools/call', { name, arguments: args })).json();
  return { ...body.result, data: body.result.isError ? body.result.content[0].text : JSON.parse(body.result.content[0].text) };
};

describe('connector is off by default', () => {
  it('answers 503 on every connector address and never touches the books', async () => {
    const { app, db } = setup({ ...ENV, FEATURE_MCP: 'false' });
    expect((await app('/mcp', jpost({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'llb_x'))).status).toBe(503);
    expect((await app('/oauth/authorize?redirect_uri=' + encodeURIComponent(REDIRECT))).status).toBe(503);
    expect((await app('/oauth/token', form({ grant_type: 'authorization_code' }))).status).toBe(503);
    expect((await app('/oauth/register', jpost({ redirect_uris: [REDIRECT] }))).status).toBe(503);
    expect(db.log).toHaveLength(0);
  });
  it('needs its secrets', async () => {
    const { app } = setup({ ...ENV, MCP_SIGNING_SECRET: undefined });
    expect((await app('/mcp', jpost({}, 'llb_x'))).status).toBe(503);
  });
});

describe('discovery and registration', () => {
  it('publishes the OAuth metadata claude.ai looks for', async () => {
    const { app } = setup();
    const prm = await (await app('/.well-known/oauth-protected-resource')).json();
    expect(prm).toMatchObject({ resource: 'https://ai.example.test/mcp', authorization_servers: ['https://ai.example.test'] });
    const asm = await (await app('/.well-known/oauth-authorization-server')).json();
    expect(asm).toMatchObject({
      authorization_endpoint: 'https://ai.example.test/oauth/authorize',
      token_endpoint: 'https://ai.example.test/oauth/token',
      registration_endpoint: 'https://ai.example.test/oauth/register',
      code_challenge_methods_supported: ['S256'],
    });
  });
  it('registers only allowed redirect addresses', async () => {
    const { app } = setup();
    expect((await app('/oauth/register', jpost({ redirect_uris: [REDIRECT] }))).status).toBe(201);
    expect((await app('/oauth/register', jpost({ redirect_uris: ['https://evil.example/cb'] }))).status).toBe(400);
    expect((await app('/oauth/register', jpost({}))).status).toBe(400);
  });
  it('tells an unauthenticated caller where to sign in', async () => {
    const { app } = setup();
    const res = await app('/mcp', jpost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="https://ai.example.test/.well-known/oauth-protected-resource"');
  });
});

describe('sign-in flow', () => {
  it('rejects a redirect address that is not on the list and requires PKCE', async () => {
    const { app } = setup();
    expect((await app('/oauth/authorize?response_type=code&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&code_challenge=x&code_challenge_method=S256')).status).toBe(400);
    const noPkce = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s`);
    expect(noPkce.status).toBe(302);
    expect(noPkce.headers.get('location')).toContain('error=invalid_request');
  });

  it('only the signed-in owner can approve, and only for their own business', async () => {
    const { app } = setup();
    const auth = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=abc&code_challenge_method=S256`);
    const request = new URL(auth.headers.get('location')!).searchParams.get('request');
    expect((await app('/oauth/approve', jpost({ request, business_id: BIZ }))).status).toBe(401);
    expect((await app('/oauth/approve', jpost({ request: 'forged.sig', business_id: BIZ }, 'good-token'))).status).toBe(400);
    // The fake database returns only the caller's rows; remove the business to mimic someone else's.
    const { app: app2 } = setup();
    const r2 = new URL((await app2(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=abc&code_challenge_method=S256`)).headers.get('location')!).searchParams.get('request');
    expect((await app2('/oauth/approve', jpost({ request: r2, business_id: 'aaaaaaaa-0000-4000-8000-0000000000ff' }, 'good-token'))).status).toBe(403);
  });

  it('cancel sends access_denied and creates no token', async () => {
    const { app, db } = setup();
    const auth = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=abc&code_challenge_method=S256&state=s1`);
    const request = new URL(auth.headers.get('location')!).searchParams.get('request');
    const out = await (await app('/oauth/approve', jpost({ request, deny: true }, 'good-token'))).json();
    expect(out.redirect).toContain('error=access_denied');
    expect(out.redirect).toContain('state=s1');
    expect(db.tables['mcp_tokens']).toHaveLength(0);
  });

  it('issues a token, stores only its hash, and the code works once', async () => {
    const { app, db } = setup();
    const verifier = 'x'.repeat(60);
    const challenge = await pkceChallenge(verifier);
    const auth = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256`);
    const request = new URL(auth.headers.get('location')!).searchParams.get('request');
    const code = new URL((await (await app('/oauth/approve', jpost({ request, business_id: BIZ, scope: 'read' }, 'good-token'))).json()).redirect).searchParams.get('code')!;
    const exchange = () => app('/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }));
    const first = await exchange();
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.token_type).toBe('Bearer');
    expect(body.scope).toBe('mcp:read');
    const stored = db.tables['mcp_tokens']![0]!;
    expect(stored['token_hash']).toBe(await sha256Hex(body.access_token));
    expect(JSON.stringify(db.tables['mcp_tokens'])).not.toContain(body.access_token);
    expect(stored).toMatchObject({ business_id: BIZ, scope: 'read' });
    // second use of the same code fails
    expect((await exchange()).status).toBe(400);
    expect(db.tables['mcp_tokens']).toHaveLength(1);
  });

  it('rejects a wrong verifier, a wrong redirect and a tampered code', async () => {
    const { app } = setup();
    const verifier = 'y'.repeat(60);
    const auth = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${await pkceChallenge(verifier)}&code_challenge_method=S256`);
    const request = new URL(auth.headers.get('location')!).searchParams.get('request');
    const code = new URL((await (await app('/oauth/approve', jpost({ request, business_id: BIZ }, 'good-token'))).json()).redirect).searchParams.get('code')!;
    const base = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT };
    expect((await app('/oauth/token', form({ ...base, code_verifier: 'z'.repeat(60) }))).status).toBe(400);
    expect((await app('/oauth/token', form({ ...base, redirect_uri: 'https://evil.example/cb' }))).status).toBe(400);
    expect((await app('/oauth/token', form({ ...base, code: code.slice(0, -3) + 'abc' }))).status).toBe(400);
    expect((await app('/oauth/token', form({ ...base, code_verifier: 'short' }))).status).toBe(400);
  });

  it('codes expire after a minute', async () => {
    const { app, db } = setup();
    const verifier = 'q'.repeat(60);
    const auth = await app(`/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${await pkceChallenge(verifier)}&code_challenge_method=S256`);
    const request = new URL(auth.headers.get('location')!).searchParams.get('request');
    const code = new URL((await (await app('/oauth/approve', jpost({ request, business_id: BIZ }, 'good-token'))).json()).redirect).searchParams.get('code')!;
    const late = bankApp(ENV, db, fakePlaid({ accounts: [], txns: [] }).api, new Date(NOW.getTime() + 120_000));
    expect((await late('/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }))).status).toBe(400);
  });
});

describe('MCP session', () => {
  it('rejects unknown, expired and revoked tokens', async () => {
    const { app, db } = setup();
    const token = await connect(app, 'read');
    expect((await rpc(app, 'llb_nope', 'ping')).status).toBe(401);
    expect((await rpc(app, token, 'ping')).status).toBe(200);
    db.tables['mcp_tokens']![0]!['revoked_at'] = NOW.toISOString();
    expect((await rpc(app, token, 'ping')).status).toBe(401);
    db.tables['mcp_tokens']![0]!['revoked_at'] = null;
    db.tables['mcp_tokens']![0]!['expires_at'] = '2026-01-01T00:00:00.000Z';
    expect((await rpc(app, token, 'ping')).status).toBe(401);
  });

  it('initializes and lists only the tools the connection allows', async () => {
    const { app } = setup();
    const readOnly = await connect(app, 'read');
    const init = await (await rpc(app, readOnly, 'initialize', { protocolVersion: '2025-06-18' })).json();
    expect(init.result.serverInfo.name).toBe('ledgerline-books');
    const names = (await (await rpc(app, readOnly, 'tools/list')).json()).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(['list_transactions', 'review_queue', 'list_categories', 'list_accounts', 'summary']);
    const rw = await connect(app, 'read_write');
    const all = (await (await rpc(app, rw, 'tools/list')).json()).result.tools.map((t: { name: string }) => t.name);
    expect(all).toContain('add_transaction');
    expect(all).toContain('suggest_category');
    // no tool can post, edit or delete
    expect(all.some((n: string) => /delete|post|update|edit|approve/.test(n))).toBe(false);
  });

  it('treats notifications as no reply and unknown methods as errors', async () => {
    const { app } = setup();
    const t = await connect(app, 'read');
    expect((await rpc(app, t, 'notifications/initialized', undefined, true)).status).toBe(202);
    expect((await (await rpc(app, t, 'nope')).json()).error.code).toBe(-32601);
    expect((await app('/mcp', { method: 'GET' })).status).toBe(405);
  });

  it('reads only this business and logs every call as channel mcp', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read');
    const r = await call(app, t, 'list_transactions');
    expect(r.data.transactions.map((x: { id: string }) => x.id).sort()).toEqual([T1, T_REVIEWED].sort());
    expect(r.data.transactions.find((x: { id: string }) => x.id === T_REVIEWED).amount).toBe('100.10');
    const q = await call(app, t, 'review_queue');
    expect(q.data.transactions.map((x: { id: string }) => x.id)).toEqual([T1]);
    const logs = db.tables['ai_interactions']!;
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ business_id: BIZ, channel: 'mcp', tool_name: 'list_transactions', model: null, input_tokens: 0 });
  });

  it('computes the summary in whole cents', () => {
    const s = summarize(
      [{ amount: 0.1, category_id: 'a' }, { amount: 0.2, category_id: 'a' }, { amount: -0.3, category_id: null }, { amount: '1,000.05', category_id: 'a' }],
      new Map([['a', 'Sales']]), '2026-01-01', '2026-12-31',
    );
    expect(s).toMatchObject({ money_in: '1000.35', money_out: '-0.30', net: '1000.05', transactions: 4 });
    expect(s.by_category[0]).toEqual({ category: 'Sales', total: '1000.35' });
  });

  it('a read-only connection cannot use write tools', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read');
    const r = await call(app, t, 'add_transaction', { account_id: ACCT, date: '2026-12-05', amount: '-5', payee: 'X' });
    expect(r.isError).toBe(true);
    expect(db.tables['transactions']).toHaveLength(3);
  });

  it('add_transaction saves a pending row for review and nothing posted', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read_write');
    const r = await call(app, t, 'add_transaction', { account_id: ACCT, date: '2026-12-05', amount: '-42.50', payee: 'Acme Paper', description: 'paper' });
    expect(r.isError).toBe(false);
    const row = db.tables['transactions']!.find((x) => x['id'] === r.data.id)!;
    expect(row).toMatchObject({ source: 'mcp', status: 'pending', review_status: 'needs_review', amount: '-42.50', business_id: BIZ });
    expect(row['category_id']).toBeUndefined();
    const log = db.tables['ai_interactions']!.at(-1)!;
    expect(log).toMatchObject({ channel: 'mcp', tool_name: 'add_transaction', approved_by_user: false, records_changed: [r.data.id] });
  });

  it('add_transaction refuses bad input, other businesses, closed periods and future dates', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read_write');
    const ok = { account_id: ACCT, date: '2026-12-05', amount: '-5', payee: 'X' };
    for (const bad of [
      { amount: 'lots' }, { amount: '0' }, { date: '2026-02-30' }, { date: '2026-12-31' }, { date: '2026-01-15' },
      { payee: '  ' }, { account_id: 'bbbbbbbb-0000-4000-8000-0000000000ff' }, { account_id: 'nope' },
    ]) {
      const r = await call(app, t, 'add_transaction', { ...ok, ...bad });
      expect(r.isError, JSON.stringify(bad)).toBe(true);
    }
    expect(db.tables['transactions']).toHaveLength(3);
  });

  it('suggest_category only writes a suggestion on a waiting transaction', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read_write');
    const r = await call(app, t, 'suggest_category', { transaction_id: T1, category_id: CAT, reason: 'Office supplies store', confidence: 0.9 });
    expect(r.isError).toBe(false);
    expect(db.tables['transactions']!.find((x) => x['id'] === T1)).toMatchObject({
      ai_category_id: CAT, ai_confidence: 0.9, ai_reason: 'Office supplies store', review_status: 'needs_review', category_id: null,
    });
    // reviewed, another business's, and unknown rows are refused
    for (const id of [T_REVIEWED, T_OTHER, 'dddddddd-0000-4000-8000-0000000000ff']) {
      expect((await call(app, t, 'suggest_category', { transaction_id: id, category_id: CAT, reason: 'x' })).isError).toBe(true);
    }
    expect(db.tables['transactions']!.find((x) => x['id'] === T_REVIEWED)!['ai_category_id']).toBeUndefined();
    expect(db.tables['transactions']!.find((x) => x['id'] === T_OTHER)!['ai_category_id']).toBeUndefined();
  });

  it('validates arguments and logs refused calls too', async () => {
    const { app, db } = setup();
    const t = await connect(app, 'read');
    expect((await call(app, t, 'list_transactions', { from: 'yesterday' })).isError).toBe(true);
    expect((await call(app, t, 'list_transactions', { limit: 0 })).isError).toBe(true);
    expect((await call(app, t, 'summary', { from: '2026-01-01' })).isError).toBe(true);
    expect((await (await rpc(app, t, 'tools/call', { name: 'drop_everything' })).json()).error.code).toBe(-32602);
    expect(db.tables['ai_interactions']!.length).toBeGreaterThanOrEqual(3);
  });

  it('rate limits per business', async () => {
    const { app } = setup();
    const t = await connect(app, 'read');
    for (let i = 0; i < 5; i++) expect((await call(app, t, 'list_accounts')).isError).toBe(false);
    const r = await call(app, t, 'list_accounts');
    expect(r.isError).toBe(true);
    expect(r.data).toContain('Too many requests');
  });
});
