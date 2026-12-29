import { APP_CONFIG } from './app-config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { AuthUser, Backend, MfaEnrollment, MfaState } from './backend';
import { PendingInvite, TableName, Tables } from './models';
import { SplitLine } from './splits';

const BUCKET = 'files';

/**
 * The database client hands back plain error objects, which show up as "[object Object]" when
 * printed. Turn one into a real Error with its message, hint and code so the screen says what failed.
 */
export function asError(e: unknown): Error {
  if (e instanceof Error) return e;
  if (e && typeof e === 'object') {
    const o = e as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    const parts = [o.message, o.details, o.hint]
      .filter((x): x is string => typeof x === 'string' && !!x.trim())
      .join(' ');
    const code = typeof o.code === 'string' && o.code ? ` (${o.code})` : '';
    if (parts) return new Error(parts + code);
  }
  return new Error('The database request failed.');
}
const PAGE = 1000;

/** Supabase backend: Postgres with row-level security, Auth, and the private "files" bucket. */
export class SupabaseBackend implements Backend {
  readonly mode = 'supabase' as const;
  private readonly db: SupabaseClient;

  constructor(url: string, anonKey: string, client?: SupabaseClient, schema = '') {
    this.db =
      client ??
      (createClient(
        url,
        anonKey,
        schema ? { db: { schema } } : undefined,
      ) as unknown as SupabaseClient);
  }

  async currentUser(): Promise<AuthUser | null> {
    const { data } = await this.db.auth.getSession();
    const u = data.session?.user;
    return u ? { id: u.id, email: u.email ?? null } : null;
  }

  async signIn(email: string, password: string): Promise<AuthUser> {
    const { data, error } = await this.db.auth.signInWithPassword({ email, password });
    if (error) throw asError(error);
    return { id: data.user.id, email: data.user.email ?? null };
  }

  async signOut(): Promise<void> {
    await this.db.auth.signOut();
  }

  async accessToken(): Promise<string | null> {
    const { data } = await this.db.auth.getSession();
    return data.session?.access_token ?? null;
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const { data } = await this.db.auth.getSession();
    const email = data.session?.user.email;
    if (!email) throw new Error('Sign in again to change your password');
    const check = await this.db.auth.signInWithPassword({ email, password: currentPassword });
    if (check.error) throw new Error('Your current password is not right');
    await this.setNewPassword(newPassword);
  }

  async sendPasswordReset(email: string, redirectTo: string): Promise<void> {
    const { error } = await this.db.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw asError(error);
  }

  async setNewPassword(newPassword: string): Promise<void> {
    const { error } = await this.db.auth.updateUser({ password: newPassword });
    if (error) throw asError(error);
  }

  async pendingInvites(): Promise<PendingInvite[]> {
    const { data, error } = await this.db.rpc('my_pending_invites');
    if (error) throw asError(error);
    return (data ?? []) as PendingInvite[];
  }

  async acceptInvite(inviteId: string): Promise<string> {
    const { data, error } = await this.db.rpc('accept_invite', { invite_id: inviteId });
    if (error) throw asError(error);
    return data as string;
  }

  // ------------------------------------------------------------ two-factor sign-in

  async mfaState(): Promise<MfaState> {
    const none = { enrolled: false, needsCode: false, factorId: null };
    const { data: session } = await this.db.auth.getSession();
    if (!session.session) return none;
    const level = await this.db.auth.mfa.getAuthenticatorAssuranceLevel();
    if (level.error) throw asError(level.error);
    const factors = await this.db.auth.mfa.listFactors();
    if (factors.error) throw asError(factors.error);
    const factor = factors.data.totp[0] ?? null; // totp lists verified factors only
    return {
      enrolled: !!factor,
      needsCode: !!factor && level.data.currentLevel !== 'aal2',
      factorId: factor?.id ?? null,
    };
  }

  async mfaEnroll(): Promise<MfaEnrollment> {
    // A setup that was started and never finished would block a new one.
    const existing = await this.db.auth.mfa.listFactors();
    if (existing.error) throw asError(existing.error);
    for (const f of existing.data.all)
      if (f.factor_type === 'totp' && f.status === 'unverified')
        await this.db.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await this.db.auth.mfa.enroll({
      factorType: 'totp',
      issuer: 'Ledgerline Books',
      friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
    });
    if (error) throw asError(error);
    return {
      factorId: data.id,
      secret: data.totp.secret,
      uri: data.totp.uri,
      qrImage: data.totp.qr_code,
    };
  }

  async mfaConfirmEnroll(factorId: string, code: string): Promise<void> {
    const { error } = await this.db.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw asError(error);
  }

  async mfaVerify(code: string): Promise<void> {
    const state = await this.mfaState();
    if (!state.factorId) throw new Error('No authenticator is set up for this login');
    await this.mfaConfirmEnroll(state.factorId, code);
  }

  async mfaDisable(factorId: string): Promise<void> {
    const { error } = await this.db.auth.mfa.unenroll({ factorId });
    if (error) throw asError(error);
    const cleared = await this.db.rpc('clear_recovery_codes');
    if (cleared.error) throw asError(cleared.error);
    await this.db.auth.refreshSession();
  }

  async mfaCancelEnroll(factorId: string): Promise<void> {
    await this.db.auth.mfa.unenroll({ factorId });
  }

  async newRecoveryCodes(): Promise<string[]> {
    const { data, error } = await this.db.rpc('generate_recovery_codes');
    if (error) throw asError(error);
    return data as string[];
  }

  async recoveryCodesLeft(): Promise<number> {
    const { data, error } = await this.db.rpc('recovery_codes_left');
    if (error) throw asError(error);
    return Number(data);
  }

  async useRecoveryCode(code: string): Promise<boolean> {
    const { data, error } = await this.db.rpc('use_recovery_code', { code });
    if (error) throw asError(error);
    if (data !== true) return false;
    // The login no longer has an authenticator; refresh so this session knows it.
    await this.db.auth.refreshSession();
    return true;
  }

  async select<T extends TableName>(table: T, match?: Partial<Tables[T]>): Promise<Tables[T][]> {
    const all: Tables[T][] = [];
    for (let from = 0; ; from += PAGE) {
      let q = this.db.from(table).select('*');
      if (match) q = q.match(match as Record<string, unknown>);
      const { data, error } = await q.range(from, from + PAGE - 1);
      if (error) throw asError(error);
      all.push(...(data as Tables[T][]).map(numeric));
      if (!data || data.length < PAGE) return all;
    }
  }

  async insert<T extends TableName>(table: T, rows: Partial<Tables[T]>[]): Promise<Tables[T][]> {
    if (!rows.length) return [];
    const { data, error } = await this.db
      .from(table)
      .insert(rows as Record<string, unknown>[])
      .select('*');
    if (error) throw asError(error);
    return (data as Tables[T][]).map(numeric);
  }

  async update<T extends TableName>(
    table: T,
    id: string,
    patch: Partial<Tables[T]>,
  ): Promise<Tables[T]> {
    const { data, error } = await this.db
      .from(table)
      .update(patch as Record<string, unknown>)
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw asError(error);
    return numeric(data as Tables[T]);
  }

  async remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void> {
    const { error } = await this.db
      .from(table)
      .delete()
      .match(match as Record<string, unknown>);
    if (error) throw asError(error);
  }

  async reconcileAccount(
    accountId: string,
    statementDate: string,
    endingBalance: number,
    transactionIds: string[],
  ): Promise<void> {
    const { error } = await this.db.rpc('reconcile_account', {
      p_account: accountId,
      p_statement_date: statementDate,
      p_ending_balance: endingBalance,
      p_txn_ids: transactionIds,
    });
    if (error) throw new Error(error.message);
  }

  async setSplits(transactionId: string, lines: SplitLine[]): Promise<void> {
    const { error } = await this.db.rpc('set_splits', { p_txn: transactionId, p_lines: lines });
    if (error) throw new Error(error.message);
  }

  async deleteTransactionForever(id: string): Promise<void> {
    const { error } = await this.db.rpc('delete_transaction_forever', { p_id: id });
    if (error) throw new Error(error.message);
  }

  async deleteCategory(id: string, moveTo: string | null): Promise<void> {
    const { error } = await this.db.rpc('delete_category', {
      p_category: id,
      p_move_to: moveTo,
    });
    if (error) throw asError(error);
  }

  async removeCategory(businessId: string, id: string, moveTo: string | null): Promise<void> {
    const { error } = await this.db.rpc('remove_category', {
      p_business: businessId,
      p_category: id,
      p_move_to: moveTo,
    });
    if (error) throw asError(error);
  }

  async mergeAccounts(
    fromId: string,
    intoId: string,
  ): Promise<{ moved: number; duplicates_removed: number }> {
    const { data, error } = await this.db.rpc('merge_accounts', {
      p_from: fromId,
      p_into: intoId,
    });
    if (error) throw asError(error);
    const r = (data ?? {}) as { moved?: number; duplicates_removed?: number };
    return { moved: r.moved ?? 0, duplicates_removed: r.duplicates_removed ?? 0 };
  }

  async deleteAccount(
    accountId: string,
    transactions: 'keep' | 'delete',
  ): Promise<{ transactions: number }> {
    const { data, error } = await this.db.rpc('delete_account', {
      p_account: accountId,
      p_transactions: transactions,
    });
    if (error) throw asError(error);
    return { transactions: (data as { transactions?: number } | null)?.transactions ?? 0 };
  }

  async resetBusinessData(businessId: string, confirmation: string): Promise<void> {
    // Note the stored file paths first: the database call removes the file rows.
    const { data: rows, error: listError } = await this.db
      .from('files')
      .select('storage_path')
      .eq('business_id', businessId);
    if (listError) throw new Error(listError.message);
    const { error } = await this.db.rpc('reset_business_data', {
      p_business: businessId,
      p_confirm: confirmation,
    });
    if (error) throw new Error(error.message);
    // The data is gone. Now remove the stored receipts and statements, in batches.
    const paths = (rows ?? []).map((r) => r.storage_path as string).filter(Boolean);
    for (let i = 0; i < paths.length; i += 100) {
      await this.db.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    }
  }

  async closePeriod(businessId: string, through: string): Promise<void> {
    const { error } = await this.db.rpc('close_period', {
      p_business: businessId,
      p_through: through,
    });
    if (error) throw new Error(error.message);
  }

  async undoReconciliation(reconciliationId: string): Promise<void> {
    const { error } = await this.db.rpc('undo_reconciliation', {
      p_reconciliation: reconciliationId,
    });
    if (error) throw new Error(error.message);
  }

  async reopenPeriod(businessId: string, reason: string): Promise<void> {
    const { error } = await this.db.rpc('reopen_period', {
      p_business: businessId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
  }

  async uploadFile(path: string, file: Blob): Promise<void> {
    const { error } = await this.db.storage.from(BUCKET).upload(path, file, { upsert: false });
    if (error) throw asError(error);
  }

  async fileUrl(path: string, downloadName?: string): Promise<string> {
    const { data, error } = await this.db.storage
      .from(BUCKET)
      .createSignedUrl(
        path,
        APP_CONFIG.signedUrlSeconds,
        downloadName ? { download: downloadName } : undefined,
      );
    if (error) throw asError(error);
    return data.signedUrl;
  }

  async removeFile(path: string): Promise<void> {
    const { error } = await this.db.storage.from(BUCKET).remove([path]);
    if (error) throw asError(error);
  }
}

/** PostgREST returns numeric columns as strings; the app works with numbers. */
const NUMERIC = new Set([
  'amount',
  'statement_ending_balance',
  'opening_balance',
  'business_use_pct',
  'deductible_pct',
  'default_business_use_pct',
  'set_business_use_pct',
  'state_tax_rate',
  'other_income_estimate',
  'ai_confidence',
  'monthly_cap_cents',
  'miles',
  'rate_per_mile',
  'value',
  'tax_year',
]);
function numeric<T>(row: T): T {
  const r = row as Record<string, unknown>;
  for (const k of Object.keys(r))
    if (NUMERIC.has(k) && typeof r[k] === 'string') r[k] = Number(r[k]);
  return row;
}
