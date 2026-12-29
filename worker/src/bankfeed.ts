import { Caller } from './auth';
import { Db } from './db';
import { Env, flag, intSetting } from './env';
import { HttpError } from './errors';
import { decryptSecret, encryptSecret } from './secrets';
import { bookAccountType, bookAmountCents, PlaidApi, PlaidError, PlaidTransaction, verifyPlaidWebhook } from './plaid';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 500;
const MAX_PAGES = 40;
const PUBLIC_TOKEN = /^public-[\w-]{8,200}$/;
const ITEM_ID = /^[\w-]{8,100}$/;
/** The history lengths the owner may pick when connecting a new bank. */
const HISTORY_CHOICES = [90, 365, 730];
const OVERLAP_DAYS = 10; // pending items can post on a later date
const MIN_SYNC_GAP_MS = 60_000;

interface ConnRow {
  id: string;
  business_id: string;
  provider_enrollment_id: string | null; // Plaid item id
  institution_name: string | null;
  status: string;
  last_synced_at: string | null;
}
interface AccountRow {
  id: string;
  provider_account_id: string | null;
  type: string;
}

export interface SyncSummary {
  connection_id: string;
  inserted: number;
  seen: number;
  skipped_pending: number;
  skipped_closed: number;
  skipped_unreadable: number;
  error?: string;
}

export interface BankDeps {
  plaid: PlaidApi;
  now: () => Date;
}

export function assertBankFeedOn(env: Env): void {
  if (!flag(env.FEATURE_BANK_FEED)) throw new HttpError(503, 'feature_off', 'This feature is switched off.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.BANK_TOKEN_KEY)
    throw new HttpError(503, 'not_configured', 'The bank feed is not set up yet.');
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Reads one connection's new posted transactions into the review queue. Never touches existing rows. */
export async function syncConnection(
  env: Env,
  svc: Db,
  deps: BankDeps,
  conn: ConnRow,
  /** Days of history for a first sync; the owner's choice when connecting. Later syncs go from the last one. */
  firstSyncDays?: number,
): Promise<SyncSummary> {
  const now = deps.now();
  const out: SyncSummary = {
    connection_id: conn.id,
    inserted: 0,
    seen: 0,
    skipped_pending: 0,
    skipped_closed: 0,
    skipped_unreadable: 0,
  };
  try {
    const [secret] = await svc.select<{ token_enc: string }>(
      'bank_connection_secrets',
      `connection_id=eq.${conn.id}&select=token_enc`,
    );
    if (!secret) throw new HttpError(409, 'no_token', 'This bank needs to be connected again.');
    const token = await decryptSecret(env.BANK_TOKEN_KEY, secret.token_enc, conn.id);
    const accounts = await svc.select<AccountRow>(
      'accounts',
      `bank_connection_id=eq.${conn.id}&is_active=eq.true&select=id,provider_account_id,type`,
    );
    const [biz] = await svc.select<{ books_closed_through: string | null }>(
      'businesses',
      `id=eq.${conn.business_id}&select=books_closed_through`,
    );
    const closedThrough = biz?.books_closed_through ?? null;
    const start = conn.last_synced_at
      ? day(new Date(new Date(conn.last_synced_at).getTime() - OVERLAP_DAYS * 86_400_000))
      : day(new Date(now.getTime() - (firstSyncDays ?? intSetting(env.BANK_FIRST_SYNC_DAYS, 90)) * 86_400_000));
    const end = day(now);

    const byPlaidId = new Map(accounts.filter((a) => a.provider_account_id).map((a) => [a.provider_account_id!, a]));
    const all: PlaidTransaction[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const batch = await deps.plaid.transactions(token, {
        start_date: start,
        end_date: end,
        count: PAGE,
        offset: all.length,
      });
      all.push(...batch.transactions);
      if (!batch.transactions.length || all.length >= batch.total) break;
    }
    const rowsByAccount = new Map<string, Record<string, unknown>[]>();
    for (const t of all) {
      const acct = byPlaidId.get(t.account_id);
      if (!acct) continue; // an account the owner did not link, or has switched off
      out.seen++;
      // Pending items change id when they post, so only posted ones are imported.
      if (t.pending) {
        out.skipped_pending++;
        continue;
      }
      const cents = bookAmountCents(t.amount);
      if (
        cents === null ||
        !/^\d{4}-\d{2}-\d{2}$/.test(t.date) ||
        !t.transaction_id ||
        (t.iso_currency_code && t.iso_currency_code !== 'USD')
      ) {
        out.skipped_unreadable++;
        continue;
      }
      if (closedThrough && t.date <= closedThrough) {
        out.skipped_closed++;
        continue;
      }
      const list = rowsByAccount.get(acct.id) ?? [];
      list.push({
        business_id: conn.business_id,
        account_id: acct.id,
        txn_date: t.date,
        posted_date: t.date,
        amount: (cents / 100).toFixed(2),
        description_raw: String(t.name ?? '').slice(0, 300),
        payee_name: t.merchant_name?.slice(0, 80) || null,
        status: 'posted',
        review_status: 'needs_review',
        source: 'bank_feed',
        external_id: t.transaction_id,
      });
      rowsByAccount.set(acct.id, list);
    }
    for (const rows of rowsByAccount.values()) {
      for (let i = 0; i < rows.length; i += 200) {
        // Rows already stored (same account and external id) are left exactly as they are.
        const added = await svc.insertIgnoringDuplicates<{ id: string }>(
          'transactions',
          rows.slice(i, i + 200),
          'account_id,external_id',
        );
        out.inserted += added.length;
      }
    }
    await svc.patch('bank_connections', `id=eq.${conn.id}`, {
      status: 'active',
      last_error: null,
      last_synced_at: now.toISOString(),
    });
  } catch (e) {
    const authProblem = e instanceof PlaidError && e.code === 'ITEM_LOGIN_REQUIRED';
    const notReady = e instanceof PlaidError && e.code === 'PRODUCT_NOT_READY';
    out.error = authProblem
      ? 'Sign in to your bank again.'
      : notReady
        ? 'The bank is still preparing your history. Press Sync now in a minute.'
        : e instanceof HttpError
          ? e.message
          : 'The bank did not answer. It will be tried again.';
    await svc
      .patch('bank_connections', `id=eq.${conn.id}`, {
        ...(authProblem ? { status: 'needs_reauth' } : {}),
        last_error: out.error,
      })
      .catch(() => undefined);
  }
  return out;
}

/** Gives the browser a one-time token to open Plaid's sign-in window. Nothing is stored. */
export async function linkToken(
  env: Env,
  userDb: Db,
  svc: Db,
  deps: BankDeps,
  caller: Caller,
  body: Record<string, unknown>,
  webhookUrl: string,
): Promise<{ link_token: string }> {
  assertBankFeedOn(env);
  const businessId = String(body['business_id'] ?? '');
  if (!UUID.test(businessId)) throw new HttpError(400, 'bad_request', 'Choose a business first.');
  const owned = await userDb.select<{ id: string }>('businesses', `id=eq.${businessId}&select=id`);
  if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');
  let accessToken: string | undefined;
  const connectionId = body['connection_id'];
  if (connectionId !== undefined && connectionId !== null) {
    // Signing in again to a bank that is already connected.
    const id = String(connectionId);
    if (!UUID.test(id)) throw new HttpError(400, 'bad_request', 'Choose a bank to sign in to.');
    const [conn] = await userDb.select<ConnRow>(
      'bank_connections',
      `id=eq.${id}&business_id=eq.${businessId}&provider=eq.plaid&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
    );
    if (!conn) throw new HttpError(403, 'forbidden', 'That bank connection is not yours.');
    const [secret] = await svc.select<{ token_enc: string }>(
      'bank_connection_secrets',
      `connection_id=eq.${conn.id}&select=token_enc`,
    );
    if (!secret) throw new HttpError(409, 'no_token', 'This bank needs to be connected again from scratch.');
    accessToken = await decryptSecret(env.BANK_TOKEN_KEY, secret.token_enc, conn.id);
  }
  // The owner picks how far back a NEW bank reads (it cannot be extended later). Otherwise the setting decides.
  const asked = Number(body['history_days']);
  const historyDays = HISTORY_CHOICES.includes(asked) ? asked : intSetting(env.BANK_FIRST_SYNC_DAYS, 90);
  const redirectUri = (env.PLAID_REDIRECT_URI ?? '').trim();
  try {
    const link_token = await deps.plaid.linkToken({
      userId: caller.userId,
      webhook: webhookUrl,
      accessToken,
      historyDays,
      ...(redirectUri.startsWith('https://') ? { redirectUri } : {}),
    });
    return { link_token };
  } catch (e) {
    if (e instanceof PlaidError)
      throw new HttpError(502, 'bank_error', 'The bank sign-in could not be started. Try again.');
    throw e;
  }
}

/** Called after Plaid's sign-in window succeeds in the browser. */
export async function enroll(
  env: Env,
  userDb: Db,
  svc: Db,
  deps: BankDeps,
  _caller: Caller,
  body: Record<string, unknown>,
): Promise<{ connection_id: string; accounts: number; sync: SyncSummary }> {
  assertBankFeedOn(env);
  const businessId = String(body['business_id'] ?? '');
  const publicToken = String(body['public_token'] ?? '');
  if (!UUID.test(businessId) || !PUBLIC_TOKEN.test(publicToken))
    throw new HttpError(400, 'bad_request', 'The bank connection details were not complete.');
  const owned = await userDb.select<{ id: string }>('businesses', `id=eq.${businessId}&select=id`);
  if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');
  const institution = String(body['institution_name'] ?? 'Bank').slice(0, 80) || 'Bank';

  // The free Plaid plan allows 10 connections for good, and every duplicate uses one up.
  const same = await userDb.select<{ id: string }>(
    'bank_connections',
    `business_id=eq.${businessId}&provider=eq.plaid&institution_name=eq.${encodeURIComponent(institution)}&status=neq.disconnected&select=id`,
  );
  if (same.length)
    throw new HttpError(
      409,
      'already_connected',
      `${institution} is already connected. Use "Sign in again" on it instead of adding it twice.`,
    );

  let accessToken: string;
  let itemId: string;
  let plaidAccounts;
  try {
    ({ accessToken, itemId } = await deps.plaid.exchange(publicToken));
    plaidAccounts = await deps.plaid.accounts(accessToken);
  } catch (e) {
    if (e instanceof PlaidError)
      throw new HttpError(502, 'bank_error', 'The bank connection could not be checked. Try again.');
    throw e;
  }
  if (!ITEM_ID.test(itemId))
    throw new HttpError(502, 'bank_error', 'The bank connection could not be checked. Try again.');
  if (!plaidAccounts.length)
    throw new HttpError(422, 'no_accounts', 'No accounts were shared. Connect again and pick an account.');

  let [conn] = await userDb.select<ConnRow>(
    'bank_connections',
    `business_id=eq.${businessId}&provider=eq.plaid&provider_enrollment_id=eq.${itemId}&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (conn) {
    await svc.patch('bank_connections', `id=eq.${conn.id}`, { status: 'active', last_error: null });
    conn = { ...conn, status: 'active' };
  } else {
    conn = await userDb.insertReturning<ConnRow>('bank_connections', {
      business_id: businessId,
      provider: 'plaid',
      provider_enrollment_id: itemId,
      institution_name: institution,
      status: 'active',
    });
  }
  // Tokens are stored encrypted, in a table the browser cannot read.
  await svc.upsert(
    'bank_connection_secrets',
    {
      connection_id: conn.id,
      token_enc: await encryptSecret(env.BANK_TOKEN_KEY, accessToken, conn.id),
    },
    'connection_id',
  );
  await svc.insertIgnoringDuplicates(
    'accounts',
    plaidAccounts.map((a) => ({
      business_id: businessId,
      name: `${a.name}${a.mask ? ` ••${a.mask}` : ''}`.slice(0, 80),
      type: bookAccountType(a),
      institution_name: institution,
      mask_last4: a.mask && /^\d{4}$/.test(a.mask) ? a.mask : null,
      source: 'plaid',
      bank_connection_id: conn!.id,
      provider_account_id: a.account_id,
    })),
    'bank_connection_id,provider_account_id',
  );
  const asked = Number(body['history_days']);
  const sync = await syncConnection(env, svc, deps, conn, HISTORY_CHOICES.includes(asked) ? asked : undefined);
  return { connection_id: conn.id, accounts: plaidAccounts.length, sync };
}

/** The owner pressed "Sync now". */
export async function syncNow(
  env: Env,
  userDb: Db,
  svc: Db,
  deps: BankDeps,
  body: Record<string, unknown>,
): Promise<SyncSummary | { skipped: 'recent' }> {
  assertBankFeedOn(env);
  const id = String(body['connection_id'] ?? '');
  if (!UUID.test(id)) throw new HttpError(400, 'bad_request', 'Choose a bank to sync.');
  const [conn] = await userDb.select<ConnRow>(
    'bank_connections',
    `id=eq.${id}&provider=eq.plaid&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (!conn) throw new HttpError(403, 'forbidden', 'That bank connection is not yours.');
  if (conn.status === 'disconnected') throw new HttpError(409, 'disconnected', 'This bank is disconnected.');
  if (conn.last_synced_at && deps.now().getTime() - new Date(conn.last_synced_at).getTime() < MIN_SYNC_GAP_MS)
    return { skipped: 'recent' };
  return syncConnection(env, svc, deps, conn);
}

export async function disconnect(env: Env, userDb: Db, svc: Db, body: Record<string, unknown>): Promise<{ ok: true }> {
  assertBankFeedOn(env);
  const id = String(body['connection_id'] ?? '');
  if (!UUID.test(id)) throw new HttpError(400, 'bad_request', 'Choose a bank to disconnect.');
  const [conn] = await userDb.select<{ id: string }>('bank_connections', `id=eq.${id}&select=id`);
  if (!conn) throw new HttpError(403, 'forbidden', 'That bank connection is not yours.');
  await svc.patch('bank_connections', `id=eq.${id}`, { status: 'disconnected' });
  await svc.delete('bank_connection_secrets', `connection_id=eq.${id}`);
  return { ok: true };
}

/** Plaid calls this. There is no signed-in user, so the signed token is the only proof. */
export async function webhook(
  env: Env,
  svc: Db,
  deps: BankDeps,
  rawBody: string,
  verification: string | null,
): Promise<{ ok: true; handled: string }> {
  assertBankFeedOn(env);
  if (!(await verifyPlaidWebhook(deps.plaid, verification, rawBody, deps.now())))
    throw new HttpError(401, 'bad_signature', 'Signature not accepted.');
  let event: {
    webhook_type?: string;
    webhook_code?: string;
    item_id?: string;
    error?: { error_code?: string };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'bad_request', 'Not JSON.');
  }
  const itemId = event.item_id;
  if (!itemId || !ITEM_ID.test(itemId)) return { ok: true, handled: 'ignored' };
  const [conn] = await svc.select<ConnRow>(
    'bank_connections',
    `provider=eq.plaid&provider_enrollment_id=eq.${itemId}&status=neq.disconnected&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (!conn) return { ok: true, handled: 'unknown_item' };
  const code = event.webhook_code ?? '';
  if (
    event.webhook_type === 'TRANSACTIONS' &&
    ['SYNC_UPDATES_AVAILABLE', 'DEFAULT_UPDATE', 'INITIAL_UPDATE', 'HISTORICAL_UPDATE'].includes(code)
  ) {
    await syncConnection(env, svc, deps, conn);
    return { ok: true, handled: 'synced' };
  }
  const lost =
    (event.webhook_type === 'ITEM' && code === 'ERROR' && event.error?.error_code === 'ITEM_LOGIN_REQUIRED') ||
    (event.webhook_type === 'ITEM' &&
      ['PENDING_EXPIRATION', 'PENDING_DISCONNECT', 'USER_PERMISSION_REVOKED'].includes(code));
  if (lost) {
    await svc.patch('bank_connections', `id=eq.${conn.id}`, {
      status: 'needs_reauth',
      last_error: 'The bank connection needs you to sign in again.',
    });
    return { ok: true, handled: 'needs_reauth' };
  }
  return { ok: true, handled: 'ignored' };
}
