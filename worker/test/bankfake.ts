import { Env } from '../src/env';
import { createHandler } from '../src/index';
import { TellerAccount, TellerApi, TellerError, TellerTransaction } from '../src/teller';

type Row = Record<string, unknown>;

/** A small in-memory stand-in for the parts of PostgREST the bank feed uses. */
export class MemoryDb {
  tables: Record<string, Row[]> = {
    businesses: [],
    bank_connections: [],
    bank_connection_secrets: [],
    accounts: [],
    transactions: [],
    categories: [],
    mcp_tokens: [],
    ai_interactions: [],
  };
  log: { method: string; table: string; key: string | null }[] = [];
  private n = 0;
  /** Clock for created_at on new rows. */
  now = new Date('2026-12-12T12:00:00Z');

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const table = url.pathname.split('/').pop()!;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    this.log.push({ method, table, key: headers.get('apikey') });
    const rows = (this.tables[table] ??= []);
    const filters = [...url.searchParams.entries()].filter(
      ([k]) => !['select', 'on_conflict', 'limit'].includes(k),
    );
    const match = (r: Row) =>
      filters.every(([k, v]) => {
        if (v.startsWith('eq.')) return String(r[k]) === v.slice(3);
        if (v.startsWith('neq.')) return String(r[k]) !== v.slice(4);
        if (v === 'is.null') return r[k] === null || r[k] === undefined;
        if (v.startsWith('gte.')) return String(r[k] ?? '') >= v.slice(4);
        if (v.startsWith('lte.')) return String(r[k] ?? '') <= v.slice(4);
        if (v.startsWith('gt.')) return String(r[k] ?? '') > v.slice(3);
        return true;
      });
    const prefer = headers.get('prefer') ?? '';
    if (method === 'HEAD')
      return new Response(null, { headers: { 'content-range': `*/${rows.filter(match).length}` } });
    if (method === 'GET') return new Response(JSON.stringify(rows.filter(match)));
    if (method === 'PATCH') {
      rows.filter(match).forEach((r) => Object.assign(r, JSON.parse(String(init!.body))));
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE') {
      this.tables[table] = rows.filter((r) => !match(r));
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      const body = JSON.parse(String(init!.body));
      const incoming: Row[] = Array.isArray(body) ? body : [body];
      const cols = (url.searchParams.get('on_conflict') ?? '').split(',').filter(Boolean);
      const added: Row[] = [];
      for (const r of incoming) {
        const existing = cols.length
          ? rows.find((e) => cols.every((c) => e[c] === r[c]))
          : undefined;
        if (existing) {
          if (prefer.includes('merge-duplicates')) Object.assign(existing, r);
          continue;
        }
        if (table === 'mcp_tokens' && rows.some((e) => e['token_hash'] === r['token_hash'] || e['code_hash'] === r['code_hash']))
          return new Response(null, { status: 409 });
        const row = { created_at: this.now.toISOString(), ...(table === 'accounts' ? { is_active: true } : {}), id: `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`, ...r };
        rows.push(row);
        added.push(row);
      }
      return new Response(prefer.includes('return=representation') ? JSON.stringify(added) : null, {
        status: 201,
      });
    }
    return new Response(null, { status: 405 });
  };
}

export const ENV_BANK: Env = {
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  FEATURE_BANK_FEED: 'true',
  TELLER_ENVIRONMENT: 'sandbox',
  TELLER_WEBHOOK_SECRET: 'whsec_test',
  // 32 bytes of 0x01, base64
  TELLER_TOKEN_KEY: btoa(String.fromCharCode(...new Array(32).fill(1))),
  ALLOWED_ORIGINS: '',
};

export function fakeTeller(opts: {
  accounts: TellerAccount[];
  txns: Record<string, TellerTransaction[]>;
  failWith?: number;
}) {
  const calls: { fn: string; token: string; q?: unknown }[] = [];
  const api: TellerApi = {
    async listAccounts(token) {
      calls.push({ fn: 'listAccounts', token });
      if (opts.failWith) throw new TellerError(opts.failWith);
      return opts.accounts;
    },
    async listTransactions(token, id, q) {
      calls.push({ fn: 'listTransactions', token, q });
      if (opts.failWith) throw new TellerError(opts.failWith);
      const all = opts.txns[id] ?? [];
      const start = q.from_id ? all.findIndex((t) => t.id === q.from_id) + 1 : 0;
      return all.slice(start, start + q.count);
    },
  };
  return { api, calls };
}

export function bankApp(env: Env, db: MemoryDb, teller: TellerApi, now: Date) {
  db.now = now;
  const handle = createHandler(() => ({
    verify: async (t) => {
      if (t !== 'good-token') throw new Error('bad');
      return { sub: '11111111-1111-4111-8111-111111111111' };
    },
    claude: { complete: async () => { throw new Error('Claude must not be called'); } },
    fetch: db.fetch,
    teller,
    now: () => now,
  }));
  type Res = Omit<Response, 'json'> & { json(): Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return (path: string, init: RequestInit = {}): Promise<Res> =>
    handle(new Request(`https://ai.example.test${path}`, init), env);
}

export async function sign(secret: string, t: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
  return `t=${t},v1=${[...sig].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
