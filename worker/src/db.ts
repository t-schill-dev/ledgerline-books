import { Env } from './env';
import { HttpError } from './errors';

type Fetch = typeof fetch;

/** Minimal PostgREST client. Uses the caller's token, so row-level security limits every query. */
export class Db {
  constructor(
    private readonly env: Env,
    private readonly token: string,
    private readonly doFetch: Fetch = fetch,
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      apikey: this.env.SUPABASE_ANON_KEY ?? '',
      authorization: `Bearer ${this.token}`,
      'content-type': 'application/json',
      ...extra,
    };
  }

  private url(table: string, query: string): string {
    if (!this.env.SUPABASE_URL) throw new HttpError(503, 'not_configured', 'The AI service is not set up yet.');
    return `${this.env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}${query ? `?${query}` : ''}`;
  }

  async select<T>(table: string, query: string): Promise<T[]> {
    const res = await this.doFetch(this.url(table, query), { headers: this.headers() });
    if (!res.ok) throw new HttpError(502, 'database_error', 'Could not read your books.');
    return (await res.json()) as T[];
  }

  async insert(table: string, row: Record<string, unknown>): Promise<void> {
    const res = await this.doFetch(this.url(table, ''), {
      method: 'POST',
      headers: this.headers({ prefer: 'return=minimal' }),
      body: JSON.stringify(row),
    });
    if (!res.ok) throw new HttpError(502, 'database_error', 'Could not save the usage record.');
  }

  /** Number of rows matching the filter (exact count, no rows returned). */
  async count(table: string, query: string): Promise<number> {
    const res = await this.doFetch(this.url(table, `${query}&select=id`), {
      method: 'HEAD',
      headers: this.headers({ prefer: 'count=exact' }),
    });
    if (!res.ok) throw new HttpError(502, 'database_error', 'Could not read your books.');
    const range = res.headers.get('content-range') ?? '';
    const total = Number(range.split('/')[1]);
    return Number.isFinite(total) ? total : 0;
  }
}
