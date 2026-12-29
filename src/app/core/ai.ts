import { Backend } from './backend';
import { Enrollment } from './plaid-connect';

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

/** One row Claude read from a document, to be checked by the owner before it is added. */
export interface DraftRow {
  txn_date: string;
  payee_name: string;
  description_raw: string;
  /** Dollars; negative is money out. */
  amount: number;
  amount_cents: number;
}

export interface ReadReply {
  document: { type: string; vendor: string; date: string | null; total: number | null };
  drafts: DraftRow[];
  warnings: string[];
  usage: { spent_cents: number; cap_cents: number };
}

export const DOCUMENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
];
/** Largest file the AI worker accepts: 5 MB for photos, 10 MB for PDFs. */
export function documentProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!DOCUMENT_TYPES.includes(file.type))
    return 'Choose a photo (JPG, PNG, GIF or WebP) or a PDF.';
  const max = file.type === 'application/pdf' ? 10_000_000 : 5_000_000;
  return file.size > max ? `That file is over ${max / 1_000_000} MB.` : null;
}

/** File contents as base64 text, in pieces so large files do not overflow the call stack. */
export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export interface SyncReply {
  inserted: number;
  seen: number;
  skipped_pending: number;
  skipped_closed: number;
  skipped_unreadable: number;
  error?: string;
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

  async readDocument(businessId: string, file: Blob): Promise<ReadReply> {
    return this.call('/v1/documents/read', {
      method: 'POST',
      body: JSON.stringify({
        business_id: businessId,
        media_type: file.type,
        data: await toBase64(file),
      }),
    });
  }

  bankLinkToken(
    businessId: string,
    connectionId?: string,
    historyDays?: number,
  ): Promise<{ link_token: string }> {
    return this.call('/v1/bank/link-token', {
      method: 'POST',
      body: JSON.stringify({
        business_id: businessId,
        ...(connectionId ? { connection_id: connectionId } : {}),
        ...(historyDays ? { history_days: historyDays } : {}),
      }),
    });
  }

  bankEnroll(
    businessId: string,
    e: Enrollment,
    historyDays?: number,
  ): Promise<{ connection_id: string; accounts: number; sync: SyncReply }> {
    return this.call('/v1/bank/enroll', {
      method: 'POST',
      body: JSON.stringify({
        business_id: businessId,
        public_token: e.publicToken,
        institution_name: e.institution,
        ...(historyDays ? { history_days: historyDays } : {}),
      }),
    });
  }

  /** Makes a read-only token for the TRTS hub. Shown once; only its hash is kept. */
  createHubToken(businessId: string, name: string): Promise<{ token: string; expires_at: string }> {
    return this.call('/v1/hub/token', {
      method: 'POST',
      body: JSON.stringify({ business_id: businessId, name }),
    });
  }

  bankSync(connectionId: string): Promise<SyncReply | { skipped: 'recent' }> {
    return this.call('/v1/bank/sync', {
      method: 'POST',
      body: JSON.stringify({ connection_id: connectionId }),
    });
  }

  bankDisconnect(connectionId: string): Promise<{ ok: true }> {
    return this.call('/v1/bank/disconnect', {
      method: 'POST',
      body: JSON.stringify({ connection_id: connectionId }),
    });
  }

  approveConnector(body: {
    request: string;
    business_id: string;
    scope: 'read' | 'read_write';
    deny: boolean;
  }): Promise<{ redirect: string }> {
    return this.call('/oauth/approve', { method: 'POST', body: JSON.stringify(body) });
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
