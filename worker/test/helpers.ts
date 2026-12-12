import { fakePlaid } from './bankfake';
import { ClaudeClient, ClaudeRequest, ClaudeResult } from '../src/claude';
import { Env } from '../src/env';
import { createHandler } from '../src/index';

export const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
export const USER = '11111111-1111-4111-8111-111111111111';
export const T1 = 'dddddddd-0000-4000-8000-000000000001';
export const T2 = 'dddddddd-0000-4000-8000-000000000002';
export const T3 = 'dddddddd-0000-4000-8000-000000000003';
export const NOW = new Date('2026-12-12T12:00:00Z');

export const ENV_ON: Env = {
  ANTHROPIC_API_KEY: 'test-key',
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_ANON_KEY: 'anon',
  AI_ENABLED: 'true',
  FEATURE_CATEGORIZE: 'true',
  ALLOWED_ORIGINS: 'https://books.example.test',
  RATE_LIMIT_PER_MINUTE: '3',
  MAX_BATCH: '5',
};

export interface FakeData {
  businesses: Record<string, unknown>[];
  ai_settings: Record<string, unknown>[];
  ai_interactions: Record<string, unknown>[];
  transactions: Record<string, unknown>[];
  categories: Record<string, unknown>[];
  category_preferences: Record<string, unknown>[];
}

export function baseData(): FakeData {
  const txn = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    txn_date: '2026-12-01',
    amount: '-42.50',
    description_raw: 'STAPLES 0042',
    payee_name: 'Staples',
    category_id: null,
    suggested_category_id: null,
    ai_category_id: null,
    review_status: 'needs_review',
    deleted_at: null,
    ...extra,
  });
  const cat = (id: string, code: string, name: string, kind = 'expense') => ({
    id, parent_id: null, code, name, kind, schedule_c_line: null,
    is_system: true, is_active: true, is_default: true,
  });
  return {
    businesses: [{ id: BIZ }],
    ai_settings: [{ business_id: BIZ, ai_enabled: true, monthly_cap_cents: 500 }],
    ai_interactions: [],
    transactions: [txn(T1), txn(T2, { payee_name: 'Shell', description_raw: 'SHELL OIL 5' }), txn(T3, { suggested_category_id: 'c1' })],
    categories: [
      cat('c1', 'supplies', 'Supplies'),
      cat('c2', 'car_truck', 'Car and truck'),
      cat('c3', 'uncategorized', 'Uncategorized'),
    ],
    category_preferences: [],
  };
}

export interface Fake {
  fetch: typeof fetch;
  data: FakeData;
  requests: { method: string; table: string; query: string; auth: string | null; body?: unknown }[];
}

/** A stand-in for Supabase's REST API. It ignores most filters; tests set up only the rows they want. */
export function fakeSupabase(data: FakeData, opts: { recentCalls?: number } = {}): Fake {
  const requests: Fake['requests'] = [];
  const f: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const table = url.pathname.split('/').pop() as keyof FakeData;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    requests.push({
      method, table, query: url.search, auth: headers.get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (method === 'POST') {
      data[table].push(JSON.parse(String(init!.body)));
      return new Response(null, { status: 201 });
    }
    if (method === 'HEAD') {
      const n = opts.recentCalls ?? 0;
      return new Response(null, { status: 200, headers: { 'content-range': `*/${n}` } });
    }
    let rows = data[table];
    const inFilter = url.searchParams.get('id');
    if (table === 'transactions' && inFilter?.startsWith('in.('))
      rows = rows.filter((r) => inFilter.slice(4, -1).split(',').includes(String(r['id'])));
    if (table === 'businesses' && inFilter?.startsWith('eq.'))
      rows = rows.filter((r) => r['id'] === inFilter.slice(3));
    return new Response(JSON.stringify(rows), { status: 200 });
  };
  return { fetch: f, data, requests };
}

export function fakeClaude(
  answer: (req: ClaudeRequest) => Partial<ClaudeResult> | { results: unknown[] },
) {
  const calls: ClaudeRequest[] = [];
  const client: ClaudeClient = {
    async complete(req) {
      calls.push(req);
      const a = answer(req) as Partial<ClaudeResult> & { results?: unknown[] };
      if (a.results) return { text: JSON.stringify({ results: a.results }), refused: false, inputTokens: 1000, outputTokens: 200 };
      return { text: '', refused: false, inputTokens: 1000, outputTokens: 200, ...a };
    },
  };
  return { client, calls };
}

export function appFor(env: Env, fake: Fake, claude: ClaudeClient, userId: string | null = USER) {
  const handle = createHandler(() => ({
    verify: async (token) => {
      if (token !== 'good-token' || !userId) throw new Error('bad token');
      return { sub: userId };
    },
    claude,
    fetch: fake.fetch,
    plaid: fakePlaid({ accounts: [], txns: [] }).api,
    now: () => NOW,
  }));
  type Res = Omit<Response, 'json'> & { json(): Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return (path: string, init: RequestInit & { token?: string | null } = {}): Promise<Res> => {
    const { token = 'good-token', ...rest } = init;
    const headers = new Headers(rest.headers);
    if (token) headers.set('authorization', `Bearer ${token}`);
    return handle(new Request(`https://ai.example.test${path}`, { ...rest, headers }), env);
  };
}

export function post(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
}
