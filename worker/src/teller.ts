import { Env } from './env';
import { HttpError } from './errors';
import { parseCents } from './money';

export interface TellerAccount {
  id: string;
  enrollment_id: string;
  name: string;
  type: string; // depository | credit
  subtype: string; // checking | savings | credit_card | ...
  last_four: string | null;
  currency?: string;
  institution: { id: string; name: string };
  status?: string;
}

export interface TellerTransaction {
  id: string;
  account_id: string;
  date: string;
  description: string;
  amount: string;
  status: 'posted' | 'pending';
  details?: { counterparty?: { name?: string | null } };
}

export class TellerError extends Error {
  constructor(readonly status: number) {
    super(`Teller answered ${status}`);
  }
}

/** The only way the worker reaches Teller. Tests replace it with a fake. */
export interface TellerApi {
  listAccounts(token: string): Promise<TellerAccount[]>;
  listTransactions(
    token: string,
    accountId: string,
    q: { start_date: string; end_date: string; count: number; from_id?: string },
  ): Promise<TellerTransaction[]>;
}

export function tellerApi(env: Env): TellerApi {
  const sandbox = (env.TELLER_ENVIRONMENT ?? 'sandbox') === 'sandbox';
  // Outside the sandbox Teller refuses calls without the application's client certificate.
  const doFetch: typeof fetch | undefined = sandbox
    ? fetch
    : env.TELLER_MTLS
      ? (i, init) => env.TELLER_MTLS!.fetch(i, init)
      : undefined;
  const call = async <T>(token: string, path: string): Promise<T> => {
    if (!doFetch)
      throw new HttpError(503, 'not_configured', 'The bank feed needs its Teller certificate set up first.');
    const res = await doFetch(`https://api.teller.io${path}`, {
      headers: { authorization: `Basic ${btoa(`${token}:`)}`, accept: 'application/json' },
    });
    if (!res.ok) throw new TellerError(res.status);
    return (await res.json()) as T;
  };
  return {
    listAccounts: (token) => call(token, '/accounts'),
    listTransactions: (token, id, q) => {
      const p = new URLSearchParams({ start_date: q.start_date, end_date: q.end_date, count: String(q.count) });
      if (q.from_id) p.set('from_id', q.from_id);
      return call(token, `/accounts/${encodeURIComponent(id)}/transactions?${p}`);
    },
  };
}

/**
 * Signed amount in dollars for the books (negative = money out).
 * Bank accounts: Teller's sign is kept. Credit cards: a card purchase raises the balance owed, so
 * the sign is flipped. ASSUMPTION to confirm in the Teller sandbox before first use: the app's
 * tests lock this rule in, but Teller's docs do not spell the card sign out.
 */
export function bookAmountCents(amount: string, isCreditCard: boolean): number | null {
  const cents = parseCents(amount);
  if (cents === null) return null;
  return isCreditCard ? -cents : cents;
}

export function bookAccountType(a: Pick<TellerAccount, 'type' | 'subtype'>): 'checking' | 'savings' | 'credit_card' {
  if (a.subtype === 'savings' || a.subtype === 'money_market' || a.subtype === 'certificate_of_deposit')
    return 'savings';
  if (a.type === 'credit' || a.subtype === 'credit_card') return 'credit_card';
  return 'checking';
}

/** Checks a Teller webhook: HMAC-SHA256 over "<timestamp>.<body>", fresh within 3 minutes. */
export async function verifyTellerWebhook(
  secret: string | undefined,
  header: string | null,
  body: string,
  now: Date,
): Promise<boolean> {
  if (!secret || !header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(now.getTime() / 1000 - Number(t)) > 180) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  for (const hex of sigs) {
    if (!/^[0-9a-f]{64}$/i.test(hex)) continue;
    const bytes = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
    // verify() compares in constant time
    if (await crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(`${t}.${body}`))) return true;
  }
  return false;
}
