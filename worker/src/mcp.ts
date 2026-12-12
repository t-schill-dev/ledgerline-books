import { Db } from './db';
import { Env, intSetting } from './env';
import { HttpError } from './errors';
import { logInteraction } from './guard';
import { centsToAmount, parseCents } from './money';
import { assertMcpOn, Scope } from './oauth';
import { sha256Hex } from './signing';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROTOCOL = '2025-06-18';

export interface McpSession {
  tokenId: string;
  businessId: string;
  userId: string;
  scope: Scope;
}

interface ToolDef {
  name: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
  run(svc: Db, s: McpSession, args: Record<string, unknown>, now: Date): Promise<ToolOutcome>;
}
interface ToolOutcome {
  result: unknown;
  summary: string;
  changed?: string[];
}

class ToolError extends Error {}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const str = (description: string) => ({ type: 'string', description });

function dateArg(v: unknown, name: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v);
  const d = new Date(`${s}T00:00:00Z`);
  if (!DATE.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s)
    throw new ToolError(`${name} must be a date like 2026-12-31.`);
  return s;
}
function uuidArg(v: unknown, name: string): string {
  const s = String(v ?? '');
  if (!UUID.test(s)) throw new ToolError(`${name} must be an id from a previous result.`);
  return s;
}
function limitArg(v: unknown, def: number, max: number): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new ToolError('limit must be a whole number of 1 or more.');
  return Math.min(n, max);
}

const TXN_FIELDS =
  'id,txn_date,amount,payee_name,description_raw,category_id,review_status,status,source,account_id,ai_category_id,ai_confidence,ai_reason,memo';

const money = (v: unknown) => centsToAmount(parseCents(v) ?? 0).toFixed(2);

function present(rows: Record<string, unknown>[]) {
  return rows.map((r) => ({ ...r, amount: money(r['amount']) }));
}

const TOOLS: ToolDef[] = [
  {
    name: 'list_transactions',
    description:
      'List transactions in the owner\'s books, newest first. Amounts are in dollars: negative is money out. Rows with status "pending" were added through this connector and are not counted in reports until the owner approves them.',
    write: false,
    inputSchema: obj({
      from: str('First date, YYYY-MM-DD'),
      to: str('Last date, YYYY-MM-DD'),
      review_status: { type: 'string', enum: ['needs_review', 'reviewed'] },
      search: str('Text to look for in the payee or bank description'),
      limit: { type: 'integer', description: 'Up to 100, default 25' },
    }),
    async run(svc, s, a) {
      const q = [`business_id=eq.${s.businessId}`, 'deleted_at=is.null', `select=${TXN_FIELDS}`, 'order=txn_date.desc,created_at.desc'];
      const from = dateArg(a['from'], 'from');
      const to = dateArg(a['to'], 'to');
      if (from) q.push(`txn_date=gte.${from}`);
      if (to) q.push(`txn_date=lte.${to}`);
      if (a['review_status']) {
        if (!['needs_review', 'reviewed'].includes(String(a['review_status']))) throw new ToolError('review_status must be needs_review or reviewed.');
        q.push(`review_status=eq.${a['review_status']}`);
      }
      if (a['search']) {
        const t = String(a['search']).replace(/[^\w\s&.'-]/g, '').trim().slice(0, 60);
        if (t) q.push(`or=(payee_name.ilike.*${encodeURIComponent(t)}*,description_raw.ilike.*${encodeURIComponent(t)}*)`);
      }
      q.push(`limit=${limitArg(a['limit'], 25, 100)}`);
      const rows = await svc.select<Record<string, unknown>>('transactions', q.join('&'));
      return { result: { count: rows.length, transactions: present(rows) }, summary: `Listed ${rows.length} transactions` };
    },
  },
  {
    name: 'review_queue',
    description: 'Transactions still waiting for the owner to review, newest first, with any suggestion they already have.',
    write: false,
    inputSchema: obj({ limit: { type: 'integer', description: 'Up to 100, default 25' } }),
    async run(svc, s, a) {
      const rows = await svc.select<Record<string, unknown>>(
        'transactions',
        `business_id=eq.${s.businessId}&deleted_at=is.null&review_status=eq.needs_review&select=${TXN_FIELDS}&order=txn_date.desc&limit=${limitArg(a['limit'], 25, 100)}`,
      );
      return { result: { count: rows.length, transactions: present(rows) }, summary: `Listed ${rows.length} waiting transactions` };
    },
  },
  {
    name: 'list_categories',
    description: 'Categories you can suggest (id, name, kind). Use these ids with suggest_category.',
    write: false,
    inputSchema: obj({}),
    async run(svc, s) {
      const rows = await svc.select<Record<string, unknown>>(
        'categories',
        `or=(business_id.is.null,business_id.eq.${s.businessId})&is_active=eq.true&select=id,name,kind,code&order=sort_order`,
      );
      return { result: { categories: rows }, summary: `Listed ${rows.length} categories` };
    },
  },
  {
    name: 'list_accounts',
    description: 'The owner\'s accounts (id, name, type). Use these ids with add_transaction.',
    write: false,
    inputSchema: obj({}),
    async run(svc, s) {
      const rows = await svc.select<Record<string, unknown>>(
        'accounts',
        `business_id=eq.${s.businessId}&is_active=eq.true&select=id,name,type,institution_name,mask_last4`,
      );
      return { result: { accounts: rows }, summary: `Listed ${rows.length} accounts` };
    },
  },
  {
    name: 'summary',
    description:
      'Money in, money out and net for a date range, with totals by category. Counts reviewed and waiting transactions, but not pending ones added through this connector.',
    write: false,
    inputSchema: obj({ from: str('First date, YYYY-MM-DD'), to: str('Last date, YYYY-MM-DD') }, ['from', 'to']),
    async run(svc, s, a) {
      const from = dateArg(a['from'], 'from');
      const to = dateArg(a['to'], 'to');
      if (!from || !to) throw new ToolError('Give both from and to dates.');
      const rows = await svc.select<{ amount: unknown; category_id: string | null }>(
        'transactions',
        `business_id=eq.${s.businessId}&deleted_at=is.null&status=neq.pending&txn_date=gte.${from}&txn_date=lte.${to}&select=amount,category_id&limit=10000`,
      );
      const cats = await svc.select<{ id: string; name: string }>(
        'categories',
        `or=(business_id.is.null,business_id.eq.${s.businessId})&select=id,name`,
      );
      return { result: summarize(rows, new Map(cats.map((c) => [c.id, c.name])), from, to), summary: `Summarized ${rows.length} transactions` };
    },
  },
  {
    name: 'suggest_category',
    description:
      'Suggest a category for a transaction that is waiting for review. This only adds a suggestion the owner sees in the app; nothing is filed until the owner accepts it. Needs a read and suggest connection.',
    write: true,
    inputSchema: obj(
      {
        transaction_id: str('Id from list_transactions or review_queue'),
        category_id: str('Id from list_categories'),
        reason: str('One plain sentence saying why'),
        confidence: { type: 'number', description: '0 to 1' },
      },
      ['transaction_id', 'category_id', 'reason'],
    ),
    async run(svc, s, a) {
      const id = uuidArg(a['transaction_id'], 'transaction_id');
      const cat = uuidArg(a['category_id'], 'category_id');
      const reason = String(a['reason'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!reason) throw new ToolError('Give a short reason.');
      const conf = a['confidence'] === undefined ? 0.5 : Math.min(1, Math.max(0, Number(a['confidence'])));
      if (!Number.isFinite(conf)) throw new ToolError('confidence must be a number from 0 to 1.');
      const [t] = await svc.select<{ id: string; review_status: string }>(
        'transactions',
        `id=eq.${id}&business_id=eq.${s.businessId}&deleted_at=is.null&select=id,review_status`,
      );
      if (!t) throw new ToolError('No such transaction in this business.');
      if (t.review_status !== 'needs_review') throw new ToolError('That transaction is already reviewed, so it cannot be changed.');
      const [c] = await svc.select<{ id: string }>(
        'categories',
        `id=eq.${cat}&or=(business_id.is.null,business_id.eq.${s.businessId})&select=id`,
      );
      if (!c) throw new ToolError('No such category.');
      await svc.patch('transactions', `id=eq.${id}&business_id=eq.${s.businessId}`, {
        ai_category_id: cat,
        ai_confidence: Math.round(conf * 1000) / 1000,
        ai_reason: reason,
      });
      return {
        result: { ok: true, note: 'Suggestion saved. The owner accepts or rejects it in the Review page.' },
        summary: 'Suggested a category',
        changed: [id],
      };
    },
  },
  {
    name: 'add_transaction',
    description:
      'Propose a new transaction. It is saved as pending and waiting for review: it does not count in reports until the owner approves it in the app. Amount is in dollars, negative for money out.',
    write: true,
    inputSchema: obj(
      {
        account_id: str('Id from list_accounts'),
        date: str('YYYY-MM-DD'),
        amount: str('Dollars, for example -42.50 for money out'),
        payee: str('Who was paid or who paid'),
        description: str('Optional detail'),
        memo: str('Optional note'),
      },
      ['account_id', 'date', 'amount', 'payee'],
    ),
    async run(svc, s, a, now) {
      const account = uuidArg(a['account_id'], 'account_id');
      const date = dateArg(a['date'], 'date');
      if (!date) throw new ToolError('date is required.');
      if (date > new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10)) throw new ToolError('That date is in the future.');
      const cents = parseCents(a['amount']);
      if (cents === null || cents === 0) throw new ToolError('amount must be a plain number of dollars like -42.50.');
      if (Math.abs(cents) > 100_000_000) throw new ToolError('That amount is too large.');
      const payee = String(a['payee'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!payee) throw new ToolError('payee is required.');
      const [acct] = await svc.select<{ id: string }>('accounts', `id=eq.${account}&business_id=eq.${s.businessId}&select=id`);
      if (!acct) throw new ToolError('No such account in this business.');
      const [biz] = await svc.select<{ books_closed_through: string | null }>('businesses', `id=eq.${s.businessId}&select=books_closed_through`);
      if (biz?.books_closed_through && date <= biz.books_closed_through)
        throw new ToolError(`The books are closed through ${biz.books_closed_through}.`);
      const row = await svc.insertReturning<{ id: string }>('transactions', {
        business_id: s.businessId,
        account_id: account,
        txn_date: date,
        amount: (cents / 100).toFixed(2),
        payee_name: payee,
        description_raw: String(a['description'] ?? payee).slice(0, 300),
        memo: a['memo'] ? String(a['memo']).slice(0, 300) : null,
        // The database also forces these three for anything added through the connector.
        source: 'mcp',
        status: 'pending',
        review_status: 'needs_review',
      });
      return {
        result: { ok: true, id: row.id, note: 'Saved as pending. The owner approves it in the Review page.' },
        summary: 'Proposed a transaction',
        changed: [row.id],
      };
    },
  },
];

/** Totals in whole cents, so nothing drifts. */
export function summarize(
  rows: { amount: unknown; category_id: string | null }[],
  names: Map<string, string>,
  from: string,
  to: string,
) {
  let inCents = 0;
  let outCents = 0;
  const by = new Map<string, number>();
  for (const r of rows) {
    const c = parseCents(r.amount);
    if (c === null) continue;
    if (c >= 0) inCents += c;
    else outCents += c;
    const key = r.category_id ? (names.get(r.category_id) ?? 'Other') : 'Not categorized yet';
    by.set(key, (by.get(key) ?? 0) + c);
  }
  return {
    from,
    to,
    transactions: rows.length,
    money_in: centsToAmount(inCents).toFixed(2),
    money_out: centsToAmount(outCents).toFixed(2),
    net: centsToAmount(inCents + outCents).toFixed(2),
    by_category: [...by.entries()]
      .sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))
      .map(([name, c]) => ({ category: name, total: centsToAmount(c).toFixed(2) })),
  };
}

export async function authenticateMcp(env: Env, svc: Db, request: Request, now: Date): Promise<McpSession> {
  assertMcpOn(env);
  const header = request.headers.get('authorization') ?? '';
  const raw = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const unauthorized = () => new HttpError(401, 'unauthorized', 'Connect again from Claude.');
  if (!raw.startsWith('llb_')) throw unauthorized();
  const [row] = await svc.select<{ id: string; business_id: string; user_id: string; scope: Scope }>(
    'mcp_tokens',
    `token_hash=eq.${await sha256Hex(raw)}&revoked_at=is.null&expires_at=gt.${now.toISOString()}&select=id,business_id,user_id,scope`,
  );
  if (!row) throw unauthorized();
  await svc.patch('mcp_tokens', `id=eq.${row.id}`, { last_used_at: now.toISOString() }).catch(() => undefined);
  return { tokenId: row.id, businessId: row.business_id, userId: row.user_id, scope: row.scope };
}

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}
const rpcError = (id: RpcRequest['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/**
 * Runs one read-only tool for the plain HTTP API (the TRTS hub). Write tools are never reachable
 * here, whatever the token says.
 */
export async function runReadTool(
  svc: Db,
  s: McpSession,
  name: string,
  args: Record<string, unknown>,
  now: Date,
): Promise<unknown> {
  const tool = TOOLS.find((t) => t.name === name && !t.write);
  if (!tool) throw new HttpError(404, 'not_found', 'Not found.');
  try {
    return (await tool.run(svc, s, args, now)).result;
  } catch (e) {
    if (e instanceof ToolError) throw new HttpError(400, 'bad_request', e.message);
    throw e;
  }
}

/** Handles one JSON-RPC message. Returns null for notifications. */
export async function handleRpc(
  env: Env,
  svc: Db,
  s: McpSession,
  msg: RpcRequest,
  now: Date,
): Promise<Record<string, unknown> | null> {
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg.id, -32600, 'Invalid request');
  const isNotification = msg.id === undefined;
  switch (msg.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: typeof msg.params?.['protocolVersion'] === 'string' ? msg.params['protocolVersion'] : PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'ledgerline-books', version: '1.0.0' },
          instructions:
            'Ledgerline Books for a small business. Read tools show transactions and totals. Anything you add or suggest waits for the owner to approve it in the app; you cannot post, edit or delete.',
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: TOOLS.filter((t) => !t.write || s.scope === 'read_write').map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: !t.write, destructiveHint: false, openWorldHint: false },
          })),
        },
      };
    case 'tools/call': {
      const name = String(msg.params?.['name'] ?? '');
      const args = (msg.params?.['arguments'] ?? {}) as Record<string, unknown>;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      const reply = (text: string, isError = false) => ({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text }], isError },
      });
      let summary = `${name}: refused`;
      let changed: string[] = [];
      try {
        if (tool.write && s.scope !== 'read_write') throw new ToolError('This connection is read-only. Reconnect and allow suggestions to use this.');
        const limit = intSetting(env.MCP_RATE_LIMIT_PER_MINUTE, 60);
        const since = new Date(now.getTime() - 60_000).toISOString();
        if ((await svc.count('ai_interactions', `business_id=eq.${s.businessId}&channel=eq.mcp&created_at=gte.${since}`)) >= limit)
          throw new ToolError('Too many requests. Wait a minute and try again.');
        const out = await tool.run(svc, s, args, now);
        summary = out.summary;
        changed = out.changed ?? [];
        return reply(JSON.stringify(out.result));
      } catch (e) {
        if (!(e instanceof ToolError)) {
          if (e instanceof HttpError) {
            summary = `${name}: error`;
            return reply('Something went wrong reading the books. Try again.', true);
          }
          throw e;
        }
        summary = `${name}: ${e.message}`.slice(0, 200);
        return reply(e.message, true);
      } finally {
        // Every call is logged, including refused ones. The model runs in Claude, not here, so no tokens.
        await logInteraction(svc, {
          business_id: s.businessId,
          channel: 'mcp',
          model: null,
          tool_name: name,
          request_summary: summary,
          records_changed: changed,
          approved_by_user: tool.write ? false : null,
          input_tokens: 0,
          output_tokens: 0,
        }).catch(() => undefined);
      }
    }
    default:
      return isNotification ? null : rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}
