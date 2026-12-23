import { Env } from '../src/env';
import { createHandler } from '../src/index';
import { PlaidAccount, PlaidApi, PlaidError, PlaidTransaction } from '../src/plaid';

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
    const filters = [...url.searchParams.entries()].filter(([k]) => !['select', 'on_conflict', 'limit'].includes(k));
    const match = (r: Row) =>
      filters.every(([k, v]) => {
        if (v.startsWith('eq.')) return String(r[k]) === v.slice(3);
        if (v.startsWith('like.')) return String(r[k] ?? '').startsWith(v.slice(5).replace(/\*$/, ''));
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
        const existing = cols.length ? rows.find((e) => cols.every((c) => e[c] === r[c])) : undefined;
        if (existing) {
          if (prefer.includes('merge-duplicates')) Object.assign(existing, r);
          continue;
        }
        if (
          table === 'mcp_tokens' &&
          rows.some((e) => e['token_hash'] === r['token_hash'] || e['code_hash'] === r['code_hash'])
        )
          return new Response(null, { status: 409 });
        const row = {
          created_at: this.now.toISOString(),
          ...(table === 'accounts' ? { is_active: true } : {}),
          id: `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`,
          ...r,
        };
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
  PLAID_CLIENT_ID: 'client-id',
  PLAID_SECRET: 'plaid-secret',
  PLAID_API_URL: 'https://plaid.example.test',
  // 32 bytes of 0x01, base64
  BANK_TOKEN_KEY: btoa(String.fromCharCode(...new Array(32).fill(1))),
  ALLOWED_ORIGINS: '',
};

/** A key pair standing in for the one Plaid signs webhooks with. */
const signingKeys = crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
]) as Promise<CryptoKeyPair>;

export function fakePlaid(opts: {
  accounts: PlaidAccount[];
  txns: PlaidTransaction[];
  failWith?: { status: number; code: string };
  itemId?: string;
}) {
  const calls: { fn: string; token?: string; q?: unknown }[] = [];
  const fail = () => {
    if (opts.failWith) throw new PlaidError(opts.failWith.status, opts.failWith.code);
  };
  const api: PlaidApi = {
    async linkToken(o) {
      calls.push({ fn: 'linkToken', token: o.accessToken, q: o });
      fail();
      return o.accessToken ? 'link-sandbox-update' : 'link-sandbox-new';
    },
    async exchange(publicToken) {
      calls.push({ fn: 'exchange', token: publicToken });
      fail();
      return { accessToken: 'access-sandbox-abc123', itemId: opts.itemId ?? 'item_1abcdef' };
    },
    async accounts(token) {
      calls.push({ fn: 'accounts', token });
      fail();
      return opts.accounts;
    },
    async transactions(token, q) {
      calls.push({ fn: 'transactions', token, q });
      fail();
      return {
        transactions: opts.txns.slice(q.offset, q.offset + q.count),
        total: opts.txns.length,
      };
    },
    async webhookKey() {
      const jwk = (await crypto.subtle.exportKey('jwk', (await signingKeys).publicKey)) as JsonWebKey;
      return jwk;
    },
  };
  return { api, calls };
}

const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A Plaid-Verification header for this body, made the way Plaid makes it. */
export async function plaidSignature(body: string, iat: number, tamper?: 'body'): Promise<string> {
  const hash = [
    ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tamper ? body + ' ' : body))),
  ]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const head = enc({ alg: 'ES256', kid: 'kid-1', typ: 'JWT' });
  const payload = enc({ iat, request_body_sha256: hash });
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      (await signingKeys).privateKey,
      new TextEncoder().encode(`${head}.${payload}`),
    ),
  );
  const s = btoa(String.fromCharCode(...sig))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${head}.${payload}.${s}`;
}

export function bankApp(env: Env, db: MemoryDb, plaid: PlaidApi, now: Date) {
  db.now = now;
  const handle = createHandler(() => ({
    verify: async (t) => {
      if (t !== 'good-token') throw new Error('bad');
      return { sub: '11111111-1111-4111-8111-111111111111' };
    },
    claude: {
      complete: async () => {
        throw new Error('Claude must not be called');
      },
    },
    fetch: db.fetch,
    plaid,
    now: () => now,
  }));
  type Res = Omit<Response, 'json'> & { json(): Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return (path: string, init: RequestInit = {}): Promise<Res> =>
    handle(new Request(`https://ai.example.test${path}`, init), env);
}
