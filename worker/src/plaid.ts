import { Env } from './env';
import { HttpError } from './errors';

export interface PlaidAccount {
  account_id: string;
  name: string;
  mask: string | null;
  type: string; // depository | credit | ...
  subtype: string | null; // checking | savings | credit card | ...
}

export interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  date: string;
  /** Plaid's sign: positive = money OUT of the account, negative = money in (cards too). */
  amount: number;
  iso_currency_code?: string | null;
  name?: string | null;
  merchant_name?: string | null;
  pending: boolean;
}

export class PlaidError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Plaid answered ${status} ${code}`);
  }
}

/** The only way the worker reaches Plaid. Tests replace it with a fake. */
export interface PlaidApi {
  /** accessToken is given only to re-sign-in to a bank that already exists ("update mode"). */
  linkToken(o: {
    userId: string;
    webhook: string;
    accessToken?: string;
    historyDays: number;
    /** Where an OAuth bank sends the owner back to. Needed for banks such as Chase and Bank of America. */
    redirectUri?: string;
  }): Promise<string>;
  exchange(publicToken: string): Promise<{ accessToken: string; itemId: string }>;
  accounts(accessToken: string): Promise<PlaidAccount[]>;
  transactions(
    accessToken: string,
    q: { start_date: string; end_date: string; count: number; offset: number },
  ): Promise<{ transactions: PlaidTransaction[]; total: number }>;
  /** The public key Plaid signs webhooks with, as a JWK. */
  webhookKey(kid: string): Promise<JsonWebKey>;
}

export function plaidApi(env: Env, doFetch: typeof fetch = fetch): PlaidApi {
  const call = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
    const base = (env.PLAID_API_URL ?? '').trim().replace(/\/$/, '');
    if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET || !base.startsWith('https://'))
      throw new HttpError(503, 'not_configured', 'The bank feed needs its Plaid address and keys set up first.');
    const res = await doFetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body }),
    });
    if (!res.ok) {
      const e = (await res.json().catch(() => ({}))) as { error_code?: string };
      throw new PlaidError(res.status, String(e.error_code ?? 'UNKNOWN'));
    }
    return (await res.json()) as T;
  };
  return {
    async linkToken(o) {
      const r = await call<{ link_token: string }>('/link/token/create', {
        client_name: 'Ledgerline Books',
        language: 'en',
        country_codes: ['US'],
        user: { client_user_id: o.userId },
        webhook: o.webhook,
        ...(o.redirectUri ? { redirect_uri: o.redirectUri } : {}),
        ...(o.accessToken
          ? { access_token: o.accessToken }
          : {
              products: ['transactions'],
              transactions: { days_requested: Math.min(Math.max(o.historyDays, 30), 730) },
            }),
      });
      return r.link_token;
    },
    async exchange(publicToken) {
      const r = await call<{ access_token: string; item_id: string }>('/item/public_token/exchange', {
        public_token: publicToken,
      });
      return { accessToken: r.access_token, itemId: r.item_id };
    },
    async accounts(accessToken) {
      return (await call<{ accounts: PlaidAccount[] }>('/accounts/get', { access_token: accessToken })).accounts;
    },
    async transactions(accessToken, q) {
      const r = await call<{ transactions: PlaidTransaction[]; total_transactions: number }>('/transactions/get', {
        access_token: accessToken,
        start_date: q.start_date,
        end_date: q.end_date,
        options: { count: q.count, offset: q.offset },
      });
      return { transactions: r.transactions, total: r.total_transactions };
    },
    async webhookKey(kid) {
      return (await call<{ key: JsonWebKey }>('/webhook_verification_key/get', { key_id: kid })).key;
    },
  };
}

/**
 * Signed amount in whole cents for the books (negative = money out). Plaid reports money leaving
 * an account (and a card purchase) as positive, so the sign is always flipped.
 */
export function bookAmountCents(amount: unknown): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount) > 1e9) return null;
  const cents = Math.round(amount * 100);
  return cents === 0 ? 0 : -cents;
}

export function bookAccountType(a: Pick<PlaidAccount, 'type' | 'subtype'>): 'checking' | 'savings' | 'credit_card' {
  const sub = (a.subtype ?? '').toLowerCase();
  if (sub === 'savings' || sub === 'money market' || sub === 'cd') return 'savings';
  if (a.type === 'credit' || sub === 'credit card') return 'credit_card';
  return 'checking';
}

const b64url = (s: string): Uint8Array => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Checks a Plaid webhook: a signed token (ES256) in the Plaid-Verification header, made with a key
 * Plaid publishes. It must be fresh (5 minutes) and carry the SHA-256 of the exact request body.
 */
export async function verifyPlaidWebhook(
  api: Pick<PlaidApi, 'webhookKey'>,
  header: string | null,
  body: string,
  now: Date,
): Promise<boolean> {
  try {
    if (!header) return false;
    const [h, p, s] = header.split('.');
    if (!h || !p || !s) return false;
    const head = JSON.parse(new TextDecoder().decode(b64url(h))) as { alg?: string; kid?: string };
    if (head.alg !== 'ES256' || !head.kid) return false;
    const jwk = await api.webhookKey(head.kid);
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      b64url(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return false;
    const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as {
      iat?: number;
      request_body_sha256?: string;
    };
    if (typeof claims.iat !== 'number' || Math.abs(now.getTime() / 1000 - claims.iat) > 300) return false;
    const digest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
    return claims.request_body_sha256 === digest;
  } catch {
    return false;
  }
}
