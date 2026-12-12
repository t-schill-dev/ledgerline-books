import { Caller } from './auth';
import { Db } from './db';
import { Env, flag, intSetting } from './env';
import { HttpError } from './errors';
import { decryptSecret, encryptSecret } from './secrets';
import {
  bookAccountType,
  bookAmountCents,
  TellerApi,
  TellerError,
  TellerTransaction,
  verifyTellerWebhook,
} from './teller';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 250;
const MAX_PAGES = 40;
const OVERLAP_DAYS = 10; // pending items can post on a later date
const MIN_SYNC_GAP_MS = 60_000;

interface ConnRow {
  id: string;
  business_id: string;
  provider_enrollment_id: string | null;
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
  teller: TellerApi;
  now: () => Date;
}

export function assertBankFeedOn(env: Env): void {
  if (!flag(env.FEATURE_BANK_FEED))
    throw new HttpError(503, 'feature_off', 'This feature is switched off.');
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TELLER_TOKEN_KEY)
    throw new HttpError(503, 'not_configured', 'The bank feed is not set up yet.');
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Reads one connection's new posted transactions into the review queue. Never touches existing rows. */
export async function syncConnection(
  env: Env,
  svc: Db,
  deps: BankDeps,
  conn: ConnRow,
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
    const token = await decryptSecret(env.TELLER_TOKEN_KEY, secret.token_enc, conn.id);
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
      : day(new Date(now.getTime() - intSetting(env.BANK_FIRST_SYNC_DAYS, 90) * 86_400_000));
    const end = day(now);

    for (const acct of accounts) {
      if (!acct.provider_account_id) continue;
      const all: TellerTransaction[] = [];
      let fromId: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await deps.teller.listTransactions(token, acct.provider_account_id, {
          start_date: start,
          end_date: end,
          count: PAGE,
          from_id: fromId,
        });
        all.push(...batch);
        if (batch.length < PAGE) break;
        fromId = batch[batch.length - 1]!.id;
      }
      const rows: Record<string, unknown>[] = [];
      for (const t of all) {
        out.seen++;
        // Pending items can change id when they post, so only posted ones are imported.
        if (t.status !== 'posted') {
          out.skipped_pending++;
          continue;
        }
        const cents = bookAmountCents(t.amount, acct.type === 'credit_card');
        if (cents === null || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !t.id) {
          out.skipped_unreadable++;
          continue;
        }
        if (closedThrough && t.date <= closedThrough) {
          out.skipped_closed++;
          continue;
        }
        rows.push({
          business_id: conn.business_id,
          account_id: acct.id,
          txn_date: t.date,
          posted_date: t.date,
          amount: (cents / 100).toFixed(2),
          description_raw: String(t.description ?? '').slice(0, 300),
          payee_name: t.details?.counterparty?.name?.slice(0, 80) || null,
          status: 'posted',
          review_status: 'needs_review',
          source: 'bank_feed',
          external_id: t.id,
        });
      }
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
    const authProblem = e instanceof TellerError && (e.status === 401 || e.status === 403);
    out.error = authProblem
      ? 'Sign in to your bank again.'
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

/** Called after Teller Connect succeeds in the browser. */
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
  const token = String(body['access_token'] ?? '');
  const enrollmentId = String(body['enrollment_id'] ?? '');
  if (!UUID.test(businessId) || !/^[\w-]{8,200}$/.test(token) || !/^enr_[\w]+$/.test(enrollmentId))
    throw new HttpError(400, 'bad_request', 'The bank connection details were not complete.');
  const owned = await userDb.select<{ id: string }>('businesses', `id=eq.${businessId}&select=id`);
  if (!owned.length) throw new HttpError(403, 'forbidden', 'That business is not yours.');

  let tellerAccounts;
  try {
    tellerAccounts = (await deps.teller.listAccounts(token)).filter((a) => a.enrollment_id === enrollmentId);
  } catch (e) {
    if (e instanceof TellerError)
      throw new HttpError(502, 'bank_error', 'The bank connection could not be checked. Try again.');
    throw e;
  }
  if (!tellerAccounts.length)
    throw new HttpError(422, 'no_accounts', 'No accounts were shared. Connect again and pick an account.');
  const institution = String(tellerAccounts[0]!.institution?.name ?? body['institution_name'] ?? 'Bank').slice(0, 80);

  let [conn] = await userDb.select<ConnRow>(
    'bank_connections',
    `business_id=eq.${businessId}&provider=eq.teller&provider_enrollment_id=eq.${enrollmentId}&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (conn) {
    await svc.patch('bank_connections', `id=eq.${conn.id}`, { status: 'active', last_error: null });
    conn = { ...conn, status: 'active' };
  } else {
    conn = await userDb.insertReturning<ConnRow>('bank_connections', {
      business_id: businessId,
      provider: 'teller',
      provider_enrollment_id: enrollmentId,
      institution_name: institution,
      status: 'active',
    });
  }
  // Tokens are stored encrypted, in a table the browser cannot read.
  await svc.upsert(
    'bank_connection_secrets',
    { connection_id: conn.id, token_enc: await encryptSecret(env.TELLER_TOKEN_KEY, token, conn.id) },
    'connection_id',
  );
  await svc.insertIgnoringDuplicates(
    'accounts',
    tellerAccounts.map((a) => ({
      business_id: businessId,
      name: `${a.name}${a.last_four ? ` ••${a.last_four}` : ''}`.slice(0, 80),
      type: bookAccountType(a),
      institution_name: institution,
      mask_last4: a.last_four && /^\d{4}$/.test(a.last_four) ? a.last_four : null,
      source: 'teller',
      bank_connection_id: conn!.id,
      provider_account_id: a.id,
    })),
    'bank_connection_id,provider_account_id',
  );
  const sync = await syncConnection(env, svc, deps, conn);
  return { connection_id: conn.id, accounts: tellerAccounts.length, sync };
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
    `id=eq.${id}&provider=eq.teller&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (!conn) throw new HttpError(403, 'forbidden', 'That bank connection is not yours.');
  if (conn.status === 'disconnected')
    throw new HttpError(409, 'disconnected', 'This bank is disconnected.');
  if (conn.last_synced_at && deps.now().getTime() - new Date(conn.last_synced_at).getTime() < MIN_SYNC_GAP_MS)
    return { skipped: 'recent' };
  return syncConnection(env, svc, deps, conn);
}

export async function disconnect(
  env: Env,
  userDb: Db,
  svc: Db,
  body: Record<string, unknown>,
): Promise<{ ok: true }> {
  assertBankFeedOn(env);
  const id = String(body['connection_id'] ?? '');
  if (!UUID.test(id)) throw new HttpError(400, 'bad_request', 'Choose a bank to disconnect.');
  const [conn] = await userDb.select<{ id: string }>('bank_connections', `id=eq.${id}&select=id`);
  if (!conn) throw new HttpError(403, 'forbidden', 'That bank connection is not yours.');
  await svc.patch('bank_connections', `id=eq.${id}`, { status: 'disconnected' });
  await svc.delete('bank_connection_secrets', `connection_id=eq.${id}`);
  return { ok: true };
}

/** Teller calls this. There is no signed-in user, so the signature is the only proof. */
export async function webhook(
  env: Env,
  svc: Db,
  deps: BankDeps,
  rawBody: string,
  signature: string | null,
): Promise<{ ok: true; handled: string }> {
  assertBankFeedOn(env);
  if (!(await verifyTellerWebhook(env.TELLER_WEBHOOK_SECRET, signature, rawBody, deps.now())))
    throw new HttpError(401, 'bad_signature', 'Signature not accepted.');
  let event: { type?: string; payload?: { enrollment_id?: string; reason?: string } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'bad_request', 'Not JSON.');
  }
  const enrollmentId = event.payload?.enrollment_id;
  if (event.type === 'webhook.test') return { ok: true, handled: 'test' };
  if (!enrollmentId || !/^enr_[\w]+$/.test(enrollmentId)) return { ok: true, handled: 'ignored' };
  const [conn] = await svc.select<ConnRow>(
    'bank_connections',
    `provider=eq.teller&provider_enrollment_id=eq.${enrollmentId}&status=neq.disconnected&select=id,business_id,provider_enrollment_id,institution_name,status,last_synced_at`,
  );
  if (!conn) return { ok: true, handled: 'unknown_enrollment' };
  if (event.type === 'transactions.processed') {
    await syncConnection(env, svc, deps, conn);
    return { ok: true, handled: 'synced' };
  }
  if (event.type === 'enrollment.disconnected') {
    await svc.patch('bank_connections', `id=eq.${conn.id}`, {
      status: 'needs_reauth',
      last_error: `The bank connection was lost (${String(event.payload?.reason ?? 'disconnected').slice(0, 60)}). Sign in again.`,
    });
    return { ok: true, handled: 'needs_reauth' };
  }
  return { ok: true, handled: 'ignored' };
}
