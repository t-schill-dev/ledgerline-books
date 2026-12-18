import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/signing';
import { bankApp, ENV_BANK, fakePlaid, MemoryDb } from './bankfake';

const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_BIZ = 'aaaaaaaa-0000-4000-8000-000000000002';
const OWNER = '11111111-1111-4111-8111-111111111111'; // the signed-in user in the fake sign-in
const ACCT = 'bbbbbbbb-0000-4000-8000-000000000001';
const CAT = 'cccccccc-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-12T12:00:00Z');
const ENV = { ...ENV_BANK, FEATURE_HUB_API: 'true' };

function setup(env = ENV) {
  const db = new MemoryDb();
  db.tables['businesses']!.push({ id: BIZ, owner_id: OWNER, books_closed_through: null });
  db.tables['accounts']!.push({ id: ACCT, business_id: BIZ, name: 'Checking', type: 'checking', is_active: true });
  db.tables['categories']!.push({
    id: CAT,
    business_id: null,
    name: 'Supplies',
    kind: 'expense',
    code: 'supplies',
    is_active: true,
  });
  db.tables['transactions']!.push({
    id: 'dddddddd-0000-4000-8000-000000000001',
    business_id: BIZ,
    account_id: ACCT,
    txn_date: '2026-12-01',
    amount: -10,
    payee_name: 'Staples',
    description_raw: 'STAPLES',
    category_id: null,
    review_status: 'needs_review',
    status: 'posted',
    source: 'bank_feed',
    deleted_at: null,
    created_at: 'x',
  });
  return { db, app: bankApp(env, db, fakePlaid({ accounts: [], txns: [] }).api, NOW) };
}
const post = (body: unknown, token: string | null = 'good-token') => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
});
const get = (token?: string): RequestInit => ({
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

async function mint(app: ReturnType<typeof setup>['app'], name?: string) {
  const res = await app('/v1/hub/token', post({ business_id: BIZ, name }));
  return (await res.json()) as { token: string; expires_at: string };
}

describe('hub token', () => {
  it('is made by the owner, shown once, and only its hash is stored', async () => {
    const { app, db } = setup();
    const out = await mint(app);
    expect(out.token).toMatch(/^llb_/);
    const row = db.tables['mcp_tokens']![0]!;
    expect(row).toMatchObject({
      business_id: BIZ,
      scope: 'read',
      client_name: 'TRTS Hub',
      token_hash: await sha256Hex(out.token),
    });
    expect(JSON.stringify(db.tables['mcp_tokens'])).not.toContain(out.token);
    expect(new Date(String(row['expires_at'])).getTime()).toBeGreaterThan(NOW.getTime() + 300 * 86_400_000);
  });
  it('keeps an optional name so tokens can be told apart, and a named token still works', async () => {
    const { app, db } = setup();
    const { token } = await mint(app, '  Hub   QA ');
    expect(db.tables['mcp_tokens']![0]!['client_name']).toBe('TRTS Hub: Hub QA');
    expect((await app('/api/v1/accounts', get(token))).status).toBe(200);
  });
  it('is refused for someone who is not the owner, when signed out, or when the feature is off', async () => {
    const { app, db } = setup();
    expect((await app('/v1/hub/token', post({ business_id: BIZ }, null))).status).toBe(401);
    db.tables['businesses']![0]!['owner_id'] = 'someone-else';
    expect((await app('/v1/hub/token', post({ business_id: BIZ }))).status).toBe(403);
    const off = setup({ ...ENV, FEATURE_HUB_API: 'false' });
    expect((await off.app('/v1/hub/token', post({ business_id: BIZ }))).status).toBe(503);
  });
});

describe('GET /api/v1 for the hub', () => {
  it('returns read-only books data for a valid token and notes when it was used', async () => {
    const { app, db } = setup();
    const { token } = await mint(app);
    const tx = await (await app('/api/v1/transactions?limit=5', get(token))).json();
    expect(tx).toMatchObject({ count: 1, transactions: [{ payee_name: 'Staples', amount: '-10.00' }] });
    expect((await (await app('/api/v1/accounts', get(token))).json()).accounts).toHaveLength(1);
    expect((await (await app('/api/v1/categories', get(token))).json()).categories).toHaveLength(1);
    expect((await app('/api/v1/summary?from=2026-12-01&to=2026-12-31', get(token))).status).toBe(200);
    expect((await (await app('/api/v1/review-queue', get(token))).json()).count).toBe(1);
    expect(db.tables['mcp_tokens']![0]!['last_used_at']).toBe(NOW.toISOString());
  });
  it('refuses missing, wrong, revoked, expired and non-hub tokens', async () => {
    const { app, db } = setup();
    const { token } = await mint(app);
    expect((await app('/api/v1/transactions')).status).toBe(401);
    expect((await app('/api/v1/transactions', get('llb_nope'))).status).toBe(401);
    expect((await app('/api/v1/transactions', get('not-a-token'))).status).toBe(401);
    const row = db.tables['mcp_tokens']![0]!;
    row['client_name'] = 'Claude';
    expect((await app('/api/v1/transactions', get(token))).status).toBe(401);
    row['client_name'] = 'TRTS Hub';
    row['revoked_at'] = NOW.toISOString();
    expect((await app('/api/v1/transactions', get(token))).status).toBe(401);
    row['revoked_at'] = null;
    row['expires_at'] = '2026-01-01T00:00:00.000Z';
    expect((await app('/api/v1/transactions', get(token))).status).toBe(401);
  });
  it('cannot write: only GET works and write tools have no path', async () => {
    const { app } = setup();
    const { token } = await mint(app);
    expect(
      (await app('/api/v1/transactions', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}` } }))
        .status,
    ).toBe(405);
    // not a hub route, so it falls through to the normal sign-in check and the token is no use there
    expect((await app('/api/v1/suggest_category', get(token))).status).toBe(401);
  });
  it('reads only its own business, and bad input is a 400', async () => {
    const { app, db } = setup();
    const { token } = await mint(app);
    db.tables['transactions']!.push({
      id: 'dddddddd-0000-4000-8000-000000000009',
      business_id: OTHER_BIZ,
      account_id: ACCT,
      txn_date: '2026-12-02',
      amount: -99,
      review_status: 'reviewed',
      deleted_at: null,
      created_at: 'y',
    });
    const asked = await (await app(`/api/v1/transactions?business_id=${OTHER_BIZ}`, get(token))).json();
    expect(asked.count).toBe(1);
    expect(JSON.stringify(asked)).not.toContain('99');
    expect((await app('/api/v1/transactions?from=nonsense', get(token))).status).toBe(400);
  });
  it('is off by default', async () => {
    const { app } = setup({ ...ENV, FEATURE_HUB_API: 'false' });
    expect((await app('/api/v1/transactions', get('llb_x'))).status).toBe(503);
  });
});
