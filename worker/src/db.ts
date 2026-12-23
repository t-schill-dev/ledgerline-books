import { Env } from './env';
import { HttpError } from './errors';

type Fetch = typeof fetch;

/** Minimal PostgREST client. Uses the caller's token, so row-level security limits every query. */
export class Db {
  constructor(
    private readonly env: Env,
    private readonly token: string,
    private readonly doFetch: Fetch = fetch,
    private readonly apiKey?: string,
  ) {}

  /** PostgREST reads the schema from Accept-Profile (reads) and Content-Profile (writes). */
  private schemaHeaders(): Record<string, string> {
    const schema = (this.env.SUPABASE_SCHEMA ?? '').trim();
    if (!schema) return {};
    if (!/^[a-z_][a-z0-9_]*$/.test(schema))
      throw new HttpError(503, 'not_configured', 'The database schema setting is not valid.');
    return { 'accept-profile': schema, 'content-profile': schema };
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    // Supabase's newer secret and publishable keys (sb_...) are not JWTs. They go in the apikey header
    // only; sending one as a Bearer token is refused. Login tokens are JWTs and still go as Bearer.
    const h: Record<string, string> = {
      ...this.schemaHeaders(),
      apikey: this.apiKey ?? this.env.SUPABASE_ANON_KEY ?? '',
      'content-type': 'application/json',
      ...extra,
    };
    if (!this.token.startsWith('sb_')) h['authorization'] = `Bearer ${this.token}`;
    return h;
  }

  /** Logs the Supabase status and its error code and message (never keys or row data), then returns the 502 for the app. */
  private async dbError(res: Response, message: string): Promise<HttpError> {
    let detail = '';
    try {
      const body = (await res.json()) as { code?: unknown; message?: unknown };
      detail = `${String(body.code ?? '')} ${String(body.message ?? '').slice(0, 200)}`.trim();
    } catch {
      detail = 'no JSON error body';
    }
    console.error('database_error', res.status, detail);
    return new HttpError(502, 'database_error', message);
  }

  private url(table: string, query: string): string {
    if (!this.env.SUPABASE_URL)
      throw new HttpError(503, 'not_configured', 'The AI service is not set up yet.');
    return `${this.env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}${query ? `?${query}` : ''}`;
  }

  async select<T>(table: string, query: string): Promise<T[]> {
    const res = await this.doFetch.call(globalThis, this.url(table, query), {
      headers: this.headers(),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not read your books.');
    return (await res.json()) as T[];
  }

  async insert(table: string, row: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch.call(globalThis, this.url(table, ''), {
      method: 'POST',
      headers: this.headers({ prefer: 'return=minimal' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save the usage record.');
  }

  /** Inserts rows, skipping any that already exist (by the unique columns). Returns the rows added. */
  async insertIgnoringDuplicates<T>(
    table: string,
    rows: Record<string, unknown>[],
    onConflict: string,
  ): Promise<T[]> {
    if (!rows.length) return [];
    const res = await this.doFetch.call(globalThis, this.url(table, `on_conflict=${onConflict}`), {
      method: 'POST',
      headers: this.headers({ prefer: 'resolution=ignore-duplicates,return=representation' }),
      body: JSON.stringify(rows),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save the transactions.');
    return (await res.json()) as T[];
  }

  async insertReturning<T>(table: string, row: Record<string, unknown>): Promise<T> {
    const res = await this.doFetch.call(globalThis, this.url(table, ''), {
      method: 'POST',
      headers: this.headers({ prefer: 'return=representation' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save.');
    return ((await res.json()) as T[])[0] as T;
  }

  /** Inserts one row and throws if the database refuses it (for example a duplicate). */
  async insertStrict(table: string, row: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch.call(globalThis, this.url(table, ''), {
      method: 'POST',
      headers: this.headers({ prefer: 'return=minimal' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw new Error(`insert failed ${res.status}`);
  }

  /** Updates rows matching a PostgREST filter, e.g. "id=eq.123". */
  async patch(table: string, filter: string, row: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch.call(globalThis, this.url(table, filter), {
      method: 'PATCH',
      headers: this.headers({ prefer: 'return=minimal' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save.');
  }

  async upsert(table: string, row: Record<string, unknown>, onConflict: string): Promise<void> {
    const res = await this.doFetch.call(globalThis, this.url(table, `on_conflict=${onConflict}`), {
      method: 'POST',
      headers: this.headers({ prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save.');
  }

  async delete(table: string, filter: string): Promise<void> {
    const res = await this.doFetch.call(globalThis, this.url(table, filter), {
      method: 'DELETE',
      headers: this.headers(),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not save.');
  }

  /** Number of rows matching the filter (exact count, no rows returned). */
  async count(table: string, query: string): Promise<number> {
    const res = await this.doFetch.call(globalThis, this.url(table, `${query}&select=id`), {
      method: 'HEAD',
      headers: this.headers({ prefer: 'count=exact' }),
    });
    if (!res.ok) throw await this.dbError(res, 'Could not read your books.');
    const range = res.headers.get('content-range') ?? '';
    const total = Number(range.split('/')[1]);
    return Number.isFinite(total) ? total : 0;
  }
}
