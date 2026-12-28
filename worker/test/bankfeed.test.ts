import { describe, expect, it } from 'vitest';
import { bookAccountType, bookAmountCents, PlaidAccount, PlaidTransaction } from '../src/plaid';
import { decryptSecret, encryptSecret } from '../src/secrets';
import { bankApp, ENV_BANK, fakePlaid, MemoryDb, plaidSignature } from './bankfake';

const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-12T12:00:00Z');
const acct = (extra: Partial<PlaidAccount> = {}): PlaidAccount => ({
  account_id: 'acc_1',
  name: 'Business Checking',
  mask: '1234',
  type: 'depository',
  subtype: 'checking',
  ...extra,
});
// Plaid reports money OUT as positive.
const txn = (id: string, amount: number, extra: Partial<PlaidTransaction> = {}): PlaidTransaction => ({
  transaction_id: id,
  account_id: 'acc_1',
  date: '2026-12-01',
  name: `DESC ${id}`,
  amount,
  iso_currency_code: 'USD',
  merchant_name: 'Acme',
  pending: false,
  ...extra,
});
const post = (body: unknown, token: string | null = 'good-token') => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
});

function setup(txns = [txn('txn_1', 12.34), txn('txn_2', -100)], env = ENV_BANK) {
  const db = new MemoryDb();
  db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
  const plaid = fakePlaid({ accounts: [acct()], txns });
  return { db, plaid, app: bankApp(env, db, plaid.api, NOW) };
}
const enrollBody = {
  business_id: BIZ,
  public_token: 'public-sandbox-abc12345',
  institution_name: 'Chase',
};

describe('money rules', () => {
  it('flips Plaid signs so money out is negative, cards included', () => {
    expect(bookAmountCents(12.34)).toBe(-1234); // purchase / withdrawal
    expect(bookAmountCents(-86.46)).toBe(8646); // deposit / card payment
    expect(bookAmountCents(0.1 + 0.2)).toBe(-30);
    expect(bookAmountCents(0)).toBe(0);
    expect(Object.is(bookAmountCents(0), 0)).toBe(true);
    expect(bookAmountCents('1.00')).toBeNull();
    expect(bookAmountCents(NaN)).toBeNull();
  });
  it('maps account types', () => {
    expect(bookAccountType({ type: 'depository', subtype: 'checking' })).toBe('checking');
    expect(bookAccountType({ type: 'depository', subtype: 'savings' })).toBe('savings');
    expect(bookAccountType({ type: 'credit', subtype: 'credit card' })).toBe('credit_card');
    expect(bookAccountType({ type: 'depository', subtype: null })).toBe('checking');
  });
});

describe('token encryption', () => {
  const key = ENV_BANK.BANK_TOKEN_KEY;
  it('round-trips and does not store the token in the clear', async () => {
    const stored = await encryptSecret(key, 'access-sandbox-abc123', 'conn-1');
    expect(stored).not.toContain('access-sandbox');
    expect(await decryptSecret(key, stored, 'conn-1')).toBe('access-sandbox-abc123');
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

describe('bank feed is off by default', () => {
  it('refuses every endpoint and never calls Plaid', async () => {
    const { app, plaid } = setup(undefined, { ...ENV_BANK, FEATURE_BANK_FEED: 'false' });
    for (const path of ['/v1/bank/link-token', '/v1/bank/enroll', '/v1/bank/sync', '/v1/bank/disconnect'])
      expect((await app(path, post(enrollBody))).status).toBe(503);
    const body = '{"webhook_type":"TRANSACTIONS"}';
    const res = await app('/webhooks/plaid', {
      method: 'POST',
      body,
      headers: {
        'plaid-verification': await plaidSignature(body, Math.floor(NOW.getTime() / 1000)),
      },
    });
    expect(res.status).toBe(503);
    expect(plaid.calls).toHaveLength(0);
  });
  it('needs the service key and the token key', async () => {
    const { app } = setup(undefined, { ...ENV_BANK, BANK_TOKEN_KEY: undefined });
    expect((await app('/v1/bank/enroll', post(enrollBody))).status).toBe(503);
  });
  it('needs a sign-in for the user endpoints', async () => {
    const { app } = setup();
    expect((await app('/v1/bank/enroll', post(enrollBody, null))).status).toBe(401);
    expect((await app('/v1/bank/link-token', post({ business_id: BIZ }, null))).status).toBe(401);
  });
});

describe('first sync length', () => {
  it('reads the history the owner chose when connecting, not only the default', async () => {
    const { app, plaid } = setup();
    await app('/v1/bank/enroll', post({ ...enrollBody, history_days: 730 }));
    const call = plaid.calls.find((c) => c.fn === 'transactions')!;
    expect((call.q as { start_date: string }).start_date).toBe('2024-12-12');
  });
});

describe('link token', () => {
  it('hands out a link token for the owner and points the webhook at this worker', async () => {
    const { app, plaid } = setup();
    const res = await app('/v1/bank/link-token', post({ business_id: BIZ }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ link_token: 'link-sandbox-new' });
    expect(plaid.calls[0]!.q).toMatchObject({
      webhook: 'https://ai.example.test/webhooks/plaid',
      historyDays: 90,
    });
    expect(plaid.calls[0]!.token).toBeUndefined();
  });
  it('uses the history length the owner picked, only from the allowed choices', async () => {
    const { app, plaid } = setup();
    await app('/v1/bank/link-token', post({ business_id: BIZ, history_days: 365 }));
    expect(plaid.calls[0]!.q).toMatchObject({ historyDays: 365 });
    await app('/v1/bank/link-token', post({ business_id: BIZ, history_days: 5000 }));
    expect(plaid.calls[1]!.q).toMatchObject({ historyDays: 90 });
  });
  it('sends the redirect address only when it is a set https address', async () => {
    const { app, plaid } = setup(undefined, { ...ENV_BANK, PLAID_REDIRECT_URI: 'https://books.example.test/import' });
    await app('/v1/bank/link-token', post({ business_id: BIZ }));
    expect(plaid.calls[0]!.q).toMatchObject({ redirectUri: 'https://books.example.test/import' });
    const other = setup(undefined, { ...ENV_BANK, PLAID_REDIRECT_URI: 'http://insecure.test' });
    await other.app('/v1/bank/link-token', post({ business_id: BIZ }));
    expect((other.plaid.calls[0]!.q as { redirectUri?: string }).redirectUri).toBeUndefined();
  });
  it('refuses a business that is not the caller’s', async () => {
    const { app, db, plaid } = setup();
    db.tables['businesses'] = [];
    expect((await app('/v1/bank/link-token', post({ business_id: BIZ }))).status).toBe(403);
    expect((await app('/v1/bank/link-token', post({ business_id: 'nope' }))).status).toBe(400);
    expect(plaid.calls).toHaveLength(0);
  });
  it('signing in again uses the stored token, never one from the browser', async () => {
    const { app, db, plaid } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const id = db.tables['bank_connections']![0]!['id'];
    const res = await app('/v1/bank/link-token', post({ business_id: BIZ, connection_id: id, access_token: 'evil' }));
    expect(await res.json()).toEqual({ link_token: 'link-sandbox-update' });
    const call = plaid.calls.filter((c) => c.fn === 'linkToken').at(-1)!;
    expect(call.token).toBe('access-sandbox-abc123');
    expect(
      (
        await app(
          '/v1/bank/link-token',
          post({ business_id: BIZ, connection_id: 'bbbbbbbb-0000-4000-8000-000000000001' }),
        )
      ).status,
    ).toBe(403);
  });
});

describe('enrollment and sync', () => {
  it('connects, stores the token encrypted, creates accounts and imports posted transactions for review', async () => {
    const { app, db } = setup([txn('txn_1', 12.34), txn('txn_2', -100), txn('txn_3', 5, { pending: true })]);
    const res = await app('/v1/bank/enroll', post(enrollBody));
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.sync).toMatchObject({ inserted: 2, seen: 3, skipped_pending: 1 });

    const conn = db.tables['bank_connections']![0]!;
    expect(conn).toMatchObject({
      provider: 'plaid',
      provider_enrollment_id: 'item_1abcdef',
      institution_name: 'Chase',
      status: 'active',
    });
    const secret = db.tables['bank_connection_secrets']![0]!;
    expect(String(secret['token_enc'])).toMatch(/^v1\./);
    expect(JSON.stringify(db.tables)).not.toContain('access-sandbox-abc123');
    expect(JSON.stringify(db.tables)).not.toContain('public-sandbox');
    expect(db.tables['accounts']![0]).toMatchObject({
      source: 'plaid',
      type: 'checking',
      provider_account_id: 'acc_1',
      mask_last4: '1234',
    });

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
    const later = bankApp(
      ENV_BANK,
      db,
      fakePlaid({ accounts: [acct()], txns: [txn('txn_1', 99.99), txn('txn_2', -100)] }).api,
      new Date(NOW.getTime() + 3_600_000),
    );
    const connId = db.tables['bank_connections']![0]!['id'];
    const res = await later('/v1/bank/sync', post({ connection_id: connId }));
    expect((await res.json()).inserted).toBe(0);
    expect(db.tables['transactions']).toHaveLength(2);
    expect(first).toMatchObject({
      review_status: 'reviewed',
      category_id: 'cat-1',
      amount: '-12.34',
    });
  });

  it('refuses to add the same bank twice, which would use up a free Plaid connection', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const res = await app('/v1/bank/enroll', post(enrollBody));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('already_connected');
    expect(db.tables['bank_connections']).toHaveLength(1);
    // a different bank is fine
    expect((await app('/v1/bank/enroll', post({ ...enrollBody, institution_name: 'Wells Fargo' }))).status).toBe(200);
  });

  it('skips transactions in a closed period', async () => {
    const { app, db } = setup([txn('txn_1', 1, { date: '2026-02-01' }), txn('txn_2', 2, { date: '2026-12-01' })]);
    db.tables['businesses']![0]!['books_closed_through'] = '2026-03-31';
    const out = await (await app('/v1/bank/enroll', post(enrollBody))).json();
    expect(out.sync).toMatchObject({ inserted: 1, skipped_closed: 1 });
  });

  it('treats card purchases as money out and payments as money in', async () => {
    const db = new MemoryDb();
    db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
    const plaid = fakePlaid({
      accounts: [acct({ type: 'credit', subtype: 'credit card' })],
      txns: [txn('txn_1', 25), txn('txn_2', -25)],
    });
    await bankApp(ENV_BANK, db, plaid.api, NOW)('/v1/bank/enroll', post(enrollBody));
    expect(db.tables['accounts']![0]!['type']).toBe('credit_card');
    expect(db.tables['transactions']!.map((t) => t['amount'])).toEqual(['-25.00', '25.00']);
  });

  it('ignores accounts the owner did not link and non-dollar rows', async () => {
    const { app, db } = setup([
      txn('txn_1', 1),
      txn('txn_2', 2, { account_id: 'acc_other' }),
      txn('txn_3', 3, { iso_currency_code: 'EUR' }),
    ]);
    const out = await (await app('/v1/bank/enroll', post(enrollBody))).json();
    expect(out.sync).toMatchObject({ inserted: 1, seen: 2, skipped_unreadable: 1 });
    expect(db.tables['transactions']).toHaveLength(1);
  });

  it('pages through long histories', async () => {
    const many = Array.from({ length: 1200 }, (_, i) => txn(`txn_${i}`, 1));
    const { app, db } = setup(many);
    await app('/v1/bank/enroll', post(enrollBody));
    expect(db.tables['transactions']).toHaveLength(1200);
  });

  it('keeps the connection and says so when the bank history is not ready yet', async () => {
    const db = new MemoryDb();
    db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
    const plaid = fakePlaid({ accounts: [acct()], txns: [] });
    const api = {
      ...plaid.api,
      transactions: async () => {
        throw new (await import('../src/plaid')).PlaidError(400, 'PRODUCT_NOT_READY');
      },
    };
    const out = await (await bankApp(ENV_BANK, db, api, NOW)('/v1/bank/enroll', post(enrollBody))).json();
    expect(out.sync.error).toContain('still preparing');
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'active' });
  });

  it('marks the connection for sign-in when the bank needs the owner to log in again', async () => {
    const db = new MemoryDb();
    db.tables['businesses']!.push({ id: BIZ, books_closed_through: null });
    const ok = fakePlaid({ accounts: [acct()], txns: [] });
    await bankApp(ENV_BANK, db, ok.api, NOW)('/v1/bank/enroll', post(enrollBody));
    const good = ok.api;
    const bad = {
      ...good,
      transactions: fakePlaid({
        accounts: [],
        txns: [],
        failWith: { status: 400, code: 'ITEM_LOGIN_REQUIRED' },
      }).api.transactions,
    };
    const connId = db.tables['bank_connections']![0]!['id'];
    const out = await bankApp(
      ENV_BANK,
      db,
      bad,
      new Date(NOW.getTime() + 3_600_000),
    )('/v1/bank/sync', post({ connection_id: connId }));
    expect((await out.json()).error).toContain('Sign in to your bank again');
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'needs_reauth' });
    // after the owner signs in again, a sync puts it back to active
    await bankApp(
      ENV_BANK,
      db,
      good,
      new Date(NOW.getTime() + 7_200_000),
    )('/v1/bank/sync', post({ connection_id: connId }));
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'active', last_error: null });
  });

  it('does not sync more than once a minute from the button', async () => {
    const { app, db, plaid } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    const before = plaid.calls.length;
    const res = await app('/v1/bank/sync', post({ connection_id: db.tables['bank_connections']![0]!['id'] }));
    expect(await res.json()).toEqual({ skipped: 'recent' });
    expect(plaid.calls).toHaveLength(before);
  });

  it('only lets the owner use a business and a connection', async () => {
    const { app, db } = setup();
    db.tables['businesses'] = []; // row-level security would return nothing
    expect((await app('/v1/bank/enroll', post(enrollBody))).status).toBe(403);
    expect((await app('/v1/bank/sync', post({ connection_id: 'bbbbbbbb-0000-4000-8000-000000000001' }))).status).toBe(
      403,
    );
  });

  it('rejects malformed details before calling Plaid', async () => {
    const { app, plaid } = setup();
    expect((await app('/v1/bank/enroll', post({ ...enrollBody, public_token: 'nope' }))).status).toBe(400);
    expect((await app('/v1/bank/enroll', post({ ...enrollBody, public_token: 'public-a b c d e f g h' }))).status).toBe(
      400,
    );
    expect(plaid.calls).toHaveLength(0);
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
    expect(db.log.some((l) => l.key === 'anon' && l.table === 'businesses')).toBe(true);
  });
});

describe('POST /webhooks/plaid', () => {
  const iat = Math.floor(NOW.getTime() / 1000);
  const send = async (
    app: ReturnType<typeof bankApp>,
    event: unknown,
    opts: { iat?: number; tamper?: 'body' } = {},
  ) => {
    const body = JSON.stringify(event);
    return app('/webhooks/plaid', {
      method: 'POST',
      body,
      headers: { 'plaid-verification': await plaidSignature(body, opts.iat ?? iat, opts.tamper) },
    });
  };
  const txEvent = {
    webhook_type: 'TRANSACTIONS',
    webhook_code: 'SYNC_UPDATES_AVAILABLE',
    item_id: 'item_1abcdef',
  };

  it('rejects unsigned, altered and stale calls without touching the database', async () => {
    const { app, db } = setup();
    expect((await app('/webhooks/plaid', { method: 'POST', body: '{}' })).status).toBe(401);
    expect(
      (
        await app('/webhooks/plaid', {
          method: 'POST',
          body: '{}',
          headers: { 'plaid-verification': 'a.b.c' },
        })
      ).status,
    ).toBe(401);
    expect((await send(app, txEvent, { tamper: 'body' })).status).toBe(401);
    expect((await send(app, txEvent, { iat: iat - 600 })).status).toBe(401);
    expect(db.log).toHaveLength(0);
  });

  it('syncs the right connection on a transactions update, with no signed-in user', async () => {
    const { app, db } = setup();
    await app('/v1/bank/enroll', post(enrollBody));
    db.tables['transactions'] = [];
    const later = bankApp(
      ENV_BANK,
      db,
      fakePlaid({ accounts: [acct()], txns: [txn('txn_9', 7)] }).api,
      new Date(NOW.getTime() + 3_600_000),
    );
    const res = await send(later, txEvent, { iat: Math.floor((NOW.getTime() + 3_600_000) / 1000) });
    expect(await res.json()).toEqual({ ok: true, handled: 'synced' });
    expect(db.tables['transactions']!.map((x) => x['external_id'])).toEqual(['txn_9']);
  });

  it('ignores unknown banks and flags lost connections for sign-in', async () => {
    const { app, db } = setup();
    expect(await (await send(app, { ...txEvent, item_id: 'item_other123' })).json()).toEqual({
      ok: true,
      handled: 'unknown_item',
    });
    await app('/v1/bank/enroll', post(enrollBody));
    await send(app, {
      webhook_type: 'ITEM',
      webhook_code: 'ERROR',
      item_id: 'item_1abcdef',
      error: { error_code: 'ITEM_LOGIN_REQUIRED' },
    });
    expect(db.tables['bank_connections']![0]).toMatchObject({ status: 'needs_reauth' });
    expect(String(db.tables['bank_connections']![0]!['last_error'])).toContain('sign in again');
    expect(
      await (
        await send(app, {
          webhook_type: 'ITEM',
          webhook_code: 'WEBHOOK_UPDATE_ACKNOWLEDGED',
          item_id: 'item_1abcdef',
        })
      ).json(),
    ).toEqual({ ok: true, handled: 'ignored' });
  });
});
