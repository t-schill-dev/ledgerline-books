import { describe, expect, it } from 'vitest';
import { toDrafts } from '../src/documents';
import { parseCents } from '../src/money';
import { appFor, baseData, BIZ, ENV_ON, fakeClaude, fakeSupabase, NOW, post } from './helpers';

const ENV = { ...ENV_ON, FEATURE_DOCUMENTS: 'true' };
const PNG = Buffer.from('not really a png').toString('base64');
const send = (extra: Record<string, unknown> = {}) =>
  post({ business_id: BIZ, media_type: 'image/png', data: PNG, ...extra });
const answer = (o: Record<string, unknown>) =>
  JSON.stringify({ document_type: 'receipt', vendor: 'Staples', document_date: '2026-12-03', total: '$42.50', lines: [], notes: '', ...o });

describe('parseCents', () => {
  it.each([
    ['42.50', 4250], ['$1,234.50', 123450], ['(12.00)', -1200], ['-3.5', -350], ['12', 1200],
    ['5.', null], ['1,23.00', null], ['abc', null], ['', null], ['1e3', null], ['12.345', null], ['0.07', 7],
  ])('%s -> %s', (input, expected) => expect(parseCents(input)).toBe(expected));
  it('accepts whole numbers of dollars and rounds floats to cents', () => {
    expect(parseCents(19.99)).toBe(1999);
    expect(parseCents(0.1 + 0.2)).toBe(30);
    expect(parseCents(Number.NaN)).toBeNull();
  });
});

describe('toDrafts', () => {
  it('makes one negative draft for a receipt', () => {
    const r = toDrafts(answer({ lines: [{ date: '', description: 'Paper and ink', amount: '42.50', direction: 'out' }] }), NOW);
    expect(r.drafts).toEqual([
      { txn_date: '2026-12-03', payee_name: 'Staples', description_raw: 'Paper and ink', amount: -42.5, amount_cents: -4250 },
    ]);
    expect(r.document).toEqual({ type: 'receipt', vendor: 'Staples', date: '2026-12-03', total: 42.5 });
    expect(r.warnings).toEqual([]);
  });
  it('keeps statement signs and skips unreadable lines with a warning', () => {
    const r = toDrafts(
      answer({
        document_type: 'statement', total: '',
        lines: [
          { date: '2026-11-02', description: 'SHELL OIL 57442', amount: '-31.07', direction: 'out' },
          { date: '2026-11-05', description: 'Client payment', amount: '1,500.00', direction: 'in' },
          { date: '2026-11-06', description: 'smudged', amount: '??', direction: 'out' },
          { date: '2026-13-40', description: 'bad date uses the document date', amount: '5.00', direction: 'out' },
        ],
      }),
      NOW,
    );
    expect(r.drafts.map((d) => d.amount_cents)).toEqual([-3107, 150000, 500]);
    expect(r.drafts[2]!.txn_date).toBe('2026-12-03');
    expect(r.warnings.join(' ')).toContain('1 line could not be read');
  });
  it('flags totals that do not match', () => {
    const r = toDrafts(answer({ lines: [{ date: '2026-12-03', description: 'x', amount: '40.00', direction: 'out' }] }), NOW);
    expect(r.warnings.join(' ')).toContain('do not add up');
  });
  it('rejects dates far in the future or before 2000', () => {
    const r = toDrafts(
      answer({ lines: [
        { date: '2031-01-01', description: 'a', amount: '1.00', direction: 'out' },
        { date: '1999-01-01', description: 'b', amount: '1.00', direction: 'out' },
      ], document_date: '' }),
      NOW,
    );
    expect(r.drafts).toEqual([]);
  });
  it('treats an "in" receipt as income and ignores unknown document types', () => {
    const r = toDrafts(answer({ document_type: 'weird', lines: [{ date: '2026-12-03', description: 'Paid', amount: '10', direction: 'in' }] }), NOW);
    expect(r.document.type).toBe('other');
    expect(r.drafts[0]!.amount_cents).toBe(1000);
  });
  it('throws on text that is not JSON', () => {
    expect(() => toDrafts('nope', NOW)).toThrow();
  });
});

describe('POST /v1/documents/read', () => {
  const ok = () =>
    fakeClaude(() => ({ text: answer({ lines: [{ date: '2026-12-03', description: 'Paper', amount: '42.50', direction: 'out' }] }) }));

  it('is off by default and never calls Claude', async () => {
    const claude = ok();
    const res = await appFor(ENV_ON, fakeSupabase(baseData()), claude.client)('/v1/documents/read', send());
    expect(res.status).toBe(503);
    expect(claude.calls).toHaveLength(0);
  });

  it('reads a photo with Sonnet, returns drafts, logs it, and writes nothing else', async () => {
    const fake = fakeSupabase(baseData());
    const claude = ok();
    const res = await appFor(ENV, fake, claude.client)('/v1/documents/read', send());
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0].amount).toBe(-42.5);
    expect(claude.calls[0]!.model).toBe('claude-sonnet-5-5');
    expect(claude.calls[0]!.content[0]).toMatchObject({ type: 'image', mediaType: 'image/png' });
    expect(fake.requests.filter((r) => r.method === 'POST').map((r) => r.table)).toEqual(['ai_interactions']);
    expect(fake.data.ai_interactions[0]).toMatchObject({ tool_name: 'read_document', model: 'claude-sonnet-5-5' });
  });

  it('sends a PDF as a document', async () => {
    const claude = ok();
    await appFor(ENV, fakeSupabase(baseData()), claude.client)('/v1/documents/read', send({ media_type: 'application/pdf' }));
    expect(claude.calls[0]!.content[0]).toMatchObject({ type: 'pdf' });
  });

  it('rejects other file types and oversized files without calling Claude', async () => {
    const claude = ok();
    const app = appFor(ENV, fakeSupabase(baseData()), claude.client);
    expect((await app('/v1/documents/read', send({ media_type: 'text/html' }))).status).toBe(400);
    expect((await app('/v1/documents/read', send({ data: 'A'.repeat(7_000_001) }))).status).toBe(413);
    expect((await app('/v1/documents/read', send({ data: 'not base64 !!' }))).status).toBe(400);
    expect(claude.calls).toHaveLength(0);
  });

  it('respects the monthly cap', async () => {
    const data = baseData();
    data.ai_settings = [{ business_id: BIZ, ai_enabled: true, monthly_cap_cents: 5 }];
    const claude = ok();
    const res = await appFor(ENV, fakeSupabase(data), claude.client)('/v1/documents/read', send());
    expect(res.status).toBe(402);
    expect(claude.calls).toHaveLength(0);
  });

  it('needs the business switch and a sign-in', async () => {
    const data = baseData();
    data.ai_settings = [];
    const claude = ok();
    expect((await appFor(ENV, fakeSupabase(data), claude.client)('/v1/documents/read', send())).status).toBe(403);
    expect((await appFor(ENV, fakeSupabase(baseData()), claude.client)('/v1/documents/read', { ...send(), token: null })).status).toBe(401);
    expect(claude.calls).toHaveLength(0);
  });

  it('logs the spend even when Claude declines', async () => {
    const fake = fakeSupabase(baseData());
    const claude = fakeClaude(() => ({ refused: true, text: '' }));
    const res = await appFor(ENV, fake, claude.client)('/v1/documents/read', send());
    expect(res.status).toBe(422);
    expect(fake.data.ai_interactions).toHaveLength(1);
  });
});
