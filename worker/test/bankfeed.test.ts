import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../src/secrets';
import { bookAccountType, bookAmountCents, verifyTellerWebhook } from '../src/teller';
import { bankApp, ENV_BANK, fakeTeller, MemoryDb, sign } from './bankfake';

const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-12T12:00:00Z');
const acct = (extra = {}) => ({
  id: 'acc_1', enrollment_id: 'enr_1', name: 'Business Checking', type: 'depository', subtype: 'checking',
  last_four: '1234', institution: { id: 'chase', name: 'Chase' }, ...extra,
});
const txn = (id: string, amount: string, extra: Record<string, unknown> = {}) => ({
  id, account_id: 'acc_1', date: '2026-12-01', description: `DESC ${id}`, amount, status: 'posted' as const,
  details: { counterparty: { name: 'Acme' } }, ...extra,
});
const post = (body: unknown, token: string | null = 'good-token') => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
});

function setup(txns = [txn('txn_1', '-12.34'), txn('txn_2', '100.00')], env = ENV_BANK) {
  const db = new MemoryDb();
  db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
  const teller = fakeTeller({ accounts: [acct()], txns: { acc_1: txns } });
  return { db, teller, app: bankApp(env, db, teller.api, NOW) };
}
const enrollBody = { business_id: BIZ, access_token: 'test_token_abc123', enrollment_id: 'enr_1' };

describe('money rules', () => {
  it('keeps bank signs and flips credit card signs', () => {
    expect(bookAmountCents('-12.34', false)).toBe(-1234);
    expect(bookAmountCents('86.46', false)).toBe(8646);
    expect(bookAmountCents('25.00', true)).toBe(-2500); // card purchase = money out
    expect(bookAmountCents('-25.00', true)).toBe(2500); // card payment/refund = money in
    expect(bookAmountCents('abc', false)).toBeNull();
  });
  it('maps account types', () => {
    expect(bookAccountType({ type: 'depository', subtype: 'checking' })).toBe('checking');
    expect(bookAccountType({ type: 'depository', subtype: 'savings' })).toBe('savings');
    expect(bookAccountType({ type: 'credit', subtype: 'credit_card' })).toBe('credit_card');
  });
});

describe('token encryption', () => {
  const key = ENV_BANK.TELLER_TOKEN_KEY;
  it('round-trips and does not store the token in the clear', async () => {
    const stored = await encryptSecret(key, 'test_token_abc123', 'conn-1');
    expect(stored).not.toContain('test_token');
    expect(await decryptSecret(key, stored, 'conn-1')).toBe('test_token_abc123');
  });
  it('refuses another connection, another key, or tampering', async () => {
    const stored = await encryptSecret(key, 'secret', 'conn-1');
    await expect(decryptSecret(key, stored, 'conn-2')).rejects.toThrow();
    await expect(decryptSecret(btoa('x'.repeat(32)), stored, 'conn-1')).rejects.toThrow();
    await expect(decryptSecret(key, stored.slice(0, -4) + 'AAAA', 'conn-1')).rejects.toThrow();
  });
  it('needs a 32 byte key', async () => {
    await expect(encryptSecret('short', 'x', 'c')).rejects.toThrow();
    await expect(encryptSecret(undefined, 'x', 'c')).rejects.toThrow();
  });
});

describe('webhook signature', () => {
  const t = Math.floor(NOW.getTime() / 1000);
  it('accepts a good signature, including during secret rotation', async () => {
    const body = '{"type":"webhook.test"}';
    const header = await sign('whsec_test', t, body);
    expect(await verifyTellerWebhook('whsec_test', header, body, NOW)).toBe(true);
    const rotated = `${await sign('old_secret', t, body)},v1=${header.split('v1=')[1]}`;
    expect(await verifyTellerWebhook('whsec_test', rotated, body, NOW)).toBe(true);
  });
  it('rejects wrong secret, changed body, old timestamps and junk', async () => {
    const body = '{"a":1}';
    expect(await verifyTellerWebhook('whsec_test', await sign('other', t, body), body, NOW)).toBe(false);
    expect(await verifyTellerWebhook('whsec_test', await sign('whsec_test', t, body), '{"a":2}', NOW)).toBe(false);
    expect(await verifyTellerWebhook('whsec_test', await sign('whsec_test', t - 400, body), body, NOW)).toBe(false);
    expect(await verifyTellerWebhook('whsec_test', 't=1,v1=zz', body, NOW)).toBe(false);
    expect(await verifyTellerWebhook('whsec_test', null, body, NOW)).toBe(false);
    expect(await verifyTellerWebhook(undefined, await sign('whsec_test', t, body), body, NOW)).toBe(false);
  });
});

describe('bank feed is off by default', () => {
  it('refuses every endpoint and never calls Teller', async () => {
    const { app, teller } = setup(undefined, { ...ENV_BANK, FEATURE_BANK_FEED: 'false' });
    for (const path of ['/v1/bank/enroll', '/v1/bank/sync', '/v1/bank/disconnect'])
      expect((await app(path, post(enrollBody))).status).toBe(503);
    const body = '{"type":"webhook.test"}';
    const res = await app('/webhooks/teller', { method: 'POST', body, headers: { 'teller-signature': await sign('whsec_test', Math.floor(NOW.getTime() / 1000), body) } });
    expect(res.status).toBe(503);
    expect(teller.calls).toHaveLength(0);
  });
  it('needs the service key and the token key', async () => {
    const { app } = setup(undefined, { ...ENV_BANK, TELLER_TOKEN_KEY: undefined });
    expect((await app('/v1/bank/enroll', post(enrollBody))).status).toBe(503);
  });
  it('needs a sign-in for the user endpoints', async () => {
    const { app } = setup();
    expect((await app('/v1/bank/enroll', post(enrollBody, null))).status).toBe(401);
  });
});

describe('enrollment and sync', () => {
  it('connects, stores the token encrypted, creates accounts and imports posted transactions for review', async () => {
    const { app, db } = setup([txn('txn_1', '-12.34'), txn('txn_2', '100.00'), txn('txn_3', '-5.00', { status: 'pending' })]);
    const res = await app('/v1/bank/enroll', post(enrollBody));
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.sync).toMatchObject({ inserted: 2, seen: 3, skipped_pending: 1 });

    const conn = db.tables['bank_connections']![0]!;
    expect(conn).toMatchObject({ provider: 'teller', provider_enrollment_id: 'enr_1', status: 'active' });
    const secret = db.tables['bank_connection_secrets']![0]!;
    expect(String(secret['token_enc'])).toMatch(/^v1\./);
    expect(JSON.stringify(db.tables)).not.toContain('test_token_abc123');
    expect(db.tables['accounts']![0]).toMatchObject({ source: 'teller', type: 'checking', provider_account_id: 'acc_1', mask_last4: '1234' });

    const txns = db.tables['transactions']!;
    expect(txns.map((t) => [t['external_id'], t['amount'], t['source'], t['review_status'], t['status']])).toEqual([
      ['txn_1', '-12.34', 'bank_feed', 'needs_review', 'posted'],
      ['txn_2', '100.00', 'bank_feed', 'needs_review', 'posted'],
    ]);
    expect(txns[0]).toMatchObject({ payee_name: 'Acme', description_raw: 'DESC txn_1' });
    expect(txns[0]).not.toHaveProperty('category_id');
    expect(conn['last_synced_at']).toBe(NOW.toISOString());
  });

  it('never imports twice and never overwrites rows the owner already reviewed', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const first = db.tables['transactions']![0]!;
    first['review_status'] = 'reviewed';
    first['category_id'] = 'cat-1';
    // Move the clock past the minimum gap and sync again with the same data from the bank.
    const later = bankApp(ENV_BANK, db, fakeTeller({ accounts: [acct()], txns: { acc_1: [txn('txn_1', '-99.99'), txn('txn_2', '100.00')] } }).api, new Date(NOW.getTime() + 3_600_000));
    const connId = db.tables['bank_connections']![0]!['id'];
    const res = await later('/v1/bank/sync', post({ connection_id: connId }));
    expect((await res.json()).inserted).toBe(0);
    expect(db.tables['transactions']).toHaveLength(2);
    expect(first).toMatchObject({ review_status: 'reviewed', category_id: 'cat-1', amount: '-12.34' });
  });

  it('enrolling the same bank again updates the connection instead of adding a second', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    await app('/v1/bank/enroll', post({ ...enrollBody, access_token: 'test_token_new999' }));
    expect(db.tables['bank_connections']).toHaveLength(1);
    expect(db.tables['accounts']).toHaveLength(1);
    expect(db.tables['transactions']).toHaveLength(2);
  });

  it('skips transactions in a closed period', async () => {
    const { app, db } = setup([txn('txn_1', '-1.00', { date: '2026-02-01' }), txn('txn_2', '-2.00', { date: '2026-12-01' })]);
    db.tables['businesses']![0]!['books_closed_through'] = '2026-03-31';
    const out = await (await app('/v1/bank/enroll', post(enrollBody))).json();
    expect(out.sync).toMatchObject({ inserted: 1, skipped_closed: 1 });
  });

  it('flips signs on credit cards', async () => {
    const db = new MemoryDb();
    db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
    const teller = fakeTeller({ accounts: [acct({ type: 'credit', subtype: 'credit_card' })], txns: { acc_1: [txn('txn_1', '25.00'), txn('txn_2', '-25.00')] } });
    await bankApp(ENV_BANK, db, teller.api, NOW)('/v1/bank/enroll', post(enrollBody));
    expect(db.tables['accounts']![0]!['type']).toBe('credit_card');
    expect(db.tables['transactions']!.map((t) => t['amount'])).toEqual(['-25.00', '25.00']);
  });

  it('pages through long histories', async () => {
    const many = Array.from({ length: 600 }, (_, i) => txn(`txn_${i}`, '-1.00'));
    const { app, db } = setup(many);
    await app('/v1/bank/enroll', post(enrollBody));
    expect(db.tables['transactions']).toHaveLength(600);
  });

  it('marks the connection for sign-in when the bank refuses the token', async () => {
    const db = new MemoryDb();
    db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
    const ok = fakeTeller({ accounts: [acct()], txns: { acc_1: [] } });
    await bankApp(ENV_BANK, db, ok.api, NOW)('/v1/bank/enroll', post(enrollBody));
    const bad = fakeTeller({ accounts: [acct()], txns: {}, failWith: 401 });
    const connId = db.tables['bank_connections']![0]!['id'];
    const out = await bankApp(ENV_BANK, db, bad.api, new Date(NOW.getTime() + 3_600_000))('/v1/bank/sync', post({ connection_id: connId }));
    expect((await out.json()).error).toContain('Sign in to your bank again');
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'needs_reauth' });
  });

  it('does not sync more than once a minute from the button', async () => {
    const { app, db, teller } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const before = teller.calls.length;
    const res = await app('/v1/bank/sync', post({ connection_id: db.tables['bank_connections']![0]!['id'] }));
    expect(await res.json()).toEqual({ skipped: 'recent' });
    expect(teller.calls).toHaveLength(before);
  });

  it('only lets the owner use a business and a connection', async () => {
    const { app, db } = setup();
    db.tables['businesses'] = []; // row-level security would return nothing
    expect((await app('/v1/bank/enroll', post(enrollBody))).status).toBe(403);
    expect((await app('/v1/bank/sync', post({ connection_id: 'bbbbbbbb-0000-4000-8000-000000000001' }))).status).toBe(403);
  });

  it('rejects malformed enrollment details before calling Teller', async () => {
    const { app, teller } = setup();
    expect((await app('/v1/bank/enroll', post({ ...enrollBody, enrollment_id: 'nope' }))).status).toBe(400);
    expect((await app('/v1/bank/enroll', post({ ...enrollBody, access_token: 'a b' }))).status).toBe(400);
    expect(teller.calls).toHaveLength(0);
  });

  it('disconnect removes the stored token', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const id = db.tables['bank_connections']![0]!['id'];
    expect((await app('/v1/bank/disconnect', post({ connection_id: id }))).status).toBe(200);
    expect(db.tables['bank_connection_secrets']).toHaveLength(0);
    expect(db.tables['bank_connections']![0]!['status']).toBe('disconnected');
    expect((await app('/v1/bank/sync', post({ connection_id: id }))).status).toBe(409);
  });

  it('uses the service key only for the bank feed writes it needs', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const serviceTables = new Set(db.log.filter((l) => l.key === 'service-role').map((l) => l.table));
    expect(serviceTables.has('bank_connection_secrets')).toBe(true);
    // ownership checks ran as the signed-in user
    expect(db.log.some((l) => l.key === 'anon' && l.table === 'businesses')).toBe(true);
  });
});

describe('POST /webhooks/teller', () => {
  const t = Math.floor(NOW.getTime() / 1000);
  const send = async (app: ReturnType<typeof bankApp>, event: unknown, secret = 'whsec_test') => {
    const body = JSON.stringify(event);
    return app('/webhooks/teller', { method: 'POST', body, headers: { 'teller-signature': await sign(secret, t, body) } });
  };

  it('rejects unsigned and wrongly signed calls without touching the database', async () => {
    const { app, db } = setup();
    expect((await app('/webhooks/teller', { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await send(app, { type: 'transactions.processed' }, 'wrong')).status).toBe(401);
    expect(db.log).toHaveLength(0);
  });

  it('answers the test event', async () => {
    const { app } = setup();
    expect(await (await send(app, { type: 'webhook.test', payload: {} })).json()).toEqual({ ok: true, handled: 'test' });
  });

  it('syncs the right connection on transactions.processed, with no signed-in user', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    db.tables['transactions'] = [];
    const later = bankApp(ENV_BANK, db, fakeTeller({ accounts: [acct()], txns: { acc_1: [txn('txn_9', '-7.00')] } }).api, new Date(NOW.getTime() + 3_600_000));
    const t2 = Math.floor((NOW.getTime() + 3_600_000) / 1000);
    const body = JSON.stringify({ type: 'transactions.processed', payload: { enrollment_id: 'enr_1' } });
    const res = await later('/webhooks/teller', { method: 'POST', body, headers: { 'teller-signature': await sign('whsec_test', t2, body) } });
    expect(await res.json()).toEqual({ ok: true, handled: 'synced' });
    expect(db.tables['transactions']!.map((x) => x['external_id'])).toEqual(['txn_9']);
  });

  it('ignores unknown enrollments and flags lost connections for sign-in', async () => {
    const { app, db } = setup();
    expect(await (await send(app, { type: 'transactions.processed', payload: { enrollment_id: 'enr_other' } })).json()).toEqual({ ok: true, handled: 'unknown_enrollment' });
    await app('/v1/bank/enroll', post(enrollBody));
    await send(app, { type: 'enrollment.disconnected', payload: { enrollment_id: 'enr_1', reason: 'disconnected.credentials_invalid' } });
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'needs_reauth' });
    expect(String(db.tables['bank_connections']![0]!['last_error'])).toContain('Sign in again');
  });
});
