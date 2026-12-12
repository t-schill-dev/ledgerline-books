import { Backend } from './backend';

/** One suggestion from Claude for a waiting transaction. */
export interface AiSuggestion {
  transaction_id: string;
  category_id: string;
  confidence: number;
  reason: string;
}

export interface CategorizeReply {
  suggestions: AiSuggestion[];
  skipped: { transaction_id: string; reason: string }[];
  usage: { spent_cents: number; cap_cents: number };
}

export interface UsageReply {
  available: boolean;
  categorize?: boolean;
  spent_cents?: number;
  cap_cents?: number;
}

/** Talks to the AI worker with the signed-in user's token. Never used in demo mode. */
export class AiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly backend: Pick<Backend, 'accessToken'>,
    private readonly doFetch: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const token = await this.backend.accessToken();
    if (!token) throw new Error('Sign in again to use Claude');
    let res: Response;
    try {
      res = await this.doFetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });
    } catch {
      throw new Error('Could not reach the Claude service. Check your connection.');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error?.message ?? 'Claude could not help this time');
    return body as T;
  }

  usage(businessId: string): Promise<UsageReply> {
    return this.call(`/v1/usage?business_id=${encodeURIComponent(businessId)}`);
  }

  categorize(businessId: string, transactionIds: string[]): Promise<CategorizeReply> {
    return this.call('/v1/categorize', {
      method: 'POST',
      body: JSON.stringify({ business_id: businessId, transaction_ids: transactionIds }),
    });
  }
}

/** Splits ids into groups the worker accepts in one call. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** "93% sure" for the review queue. */
export function confidenceLabel(c: number | null): string {
  if (c == null) return '';
  return `${Math.round(c * 100)}% sure`;
}
