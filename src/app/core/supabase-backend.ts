import { APP_CONFIG } from './app-config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { AuthUser, Backend } from './backend';
import { TableName, Tables } from './models';

const BUCKET = 'files';
const PAGE = 1000;

/** Supabase backend: Postgres with row-level security, Auth, and the private "files" bucket. */
export class SupabaseBackend implements Backend {
  readonly mode = 'supabase' as const;
  private readonly db: SupabaseClient;

  constructor(url: string, anonKey: string) {
    this.db = createClient(url, anonKey);
  }

  async currentUser(): Promise<AuthUser | null> {
    const { data } = await this.db.auth.getSession();
    const u = data.session?.user;
    return u ? { id: u.id, email: u.email ?? null } : null;
  }

  async signIn(email: string, password: string): Promise<AuthUser> {
    const { data, error } = await this.db.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return { id: data.user.id, email: data.user.email ?? null };
  }

  async signUp(email: string, password: string): Promise<AuthUser | null> {
    const { data, error } = await this.db.auth.signUp({ email, password });
    if (error) throw error;
    // With email confirmation on, there is no session until the link is clicked.
    return data.session && data.user ? { id: data.user.id, email: data.user.email ?? null } : null;
  }

  async signOut(): Promise<void> {
    await this.db.auth.signOut();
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
    if (error) throw error;
  }

  async setNewPassword(newPassword: string): Promise<void> {
    const { error } = await this.db.auth.updateUser({ password: newPassword });
    if (error) throw error;
  }

  async select<T extends TableName>(table: T, match?: Partial<Tables[T]>): Promise<Tables[T][]> {
    const all: Tables[T][] = [];
    for (let from = 0; ; from += PAGE) {
      let q = this.db.from(table).select('*');
      if (match) q = q.match(match as Record<string, unknown>);
      const { data, error } = await q.range(from, from + PAGE - 1);
      if (error) throw error;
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
    if (error) throw error;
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
    if (error) throw error;
    return numeric(data as Tables[T]);
  }

  async remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void> {
    const { error } = await this.db
      .from(table)
      .delete()
      .match(match as Record<string, unknown>);
    if (error) throw error;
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

  async undoReconciliation(reconciliationId: string): Promise<void> {
    const { error } = await this.db.rpc('undo_reconciliation', {
      p_reconciliation: reconciliationId,
    });
    if (error) throw new Error(error.message);
  }

  async uploadFile(path: string, file: Blob): Promise<void> {
    const { error } = await this.db.storage.from(BUCKET).upload(path, file, { upsert: false });
    if (error) throw error;
  }

  async fileUrl(path: string, downloadName?: string): Promise<string> {
    const { data, error } = await this.db.storage
      .from(BUCKET)
      .createSignedUrl(
        path,
        APP_CONFIG.signedUrlSeconds,
        downloadName ? { download: downloadName } : undefined,
      );
    if (error) throw error;
    return data.signedUrl;
  }

  async removeFile(path: string): Promise<void> {
    const { error } = await this.db.storage.from(BUCKET).remove([path]);
    if (error) throw error;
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
