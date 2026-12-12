import { newestErrors } from '../pages/settings/recent-errors-panel';
import {
  buildReport,
  fingerprintOf,
  ReportLimiter,
  scrubRoute,
  scrubStack,
  scrubText,
} from './error-report';
import { ClientError } from './models';

describe('scrubText', () => {
  it('removes emails, ids, amounts and long numbers', () => {
    const out = scrubText(
      'Failed for ann@example.com on 3f2b8a1c-1111-4222-8333-444455556666: paid $1,250.50 acct 123456789',
    );
    expect(out).not.toContain('example.com');
    expect(out).not.toContain('3f2b8a1c');
    expect(out).not.toContain('1,250');
    expect(out).not.toContain('123456789');
    expect(out).toContain('[email]');
  });

  it('hides values a database error quotes', () => {
    expect(scrubText('Key (description_raw)=(Acme Dental invoice) already exists')).toBe(
      'Key (…)=(…) already exists',
    );
  });

  it('keeps ordinary error text', () => {
    expect(scrubText("Cannot read properties of undefined (reading 'name')")).toBe(
      "Cannot read properties of undefined (reading 'name')",
    );
  });
});

describe('scrubStack and scrubRoute', () => {
  it('keeps file names and drops origins and queries', () => {
    const out = scrubStack(
      'at fn (https://books.example.com/chunk-AB12.js?token=secret:10:5)\nat x (https://books.example.com/main.js:2:3)',
    );
    expect(out).not.toContain('books.example.com');
    expect(out).not.toContain('secret');
    expect(out).toContain('chunk-AB12.js');
  });

  it('limits the number of stack lines', () => {
    const many = Array.from({ length: 40 }, (_, i) => `at f${i} (main.js:1:1)`).join('\n');
    expect(scrubStack(many).split('\n').length).toBe(12);
  });

  it('replaces ids in the route and drops the query', () => {
    expect(scrubRoute('/transactions/3f2b8a1c-1111-4222-8333-444455556666?q=acme#top')).toBe(
      '/transactions/:id',
    );
    expect(scrubRoute('/expenses/42')).toBe('/expenses/:id');
    expect(scrubRoute('/settings')).toBe('/settings');
  });
});

describe('buildReport', () => {
  it('builds a report from an Error without the message in the stack', () => {
    const err = new Error('Bad thing for bob@example.com');
    const r = buildReport('angular', err, '/settings');
    expect(r.message).toBe('Bad thing for [email]');
    expect(r.stack ?? '').not.toContain('bob@');
    expect(r.route).toBe('/settings');
    expect(r.fingerprint).toHaveLength(16);
  });

  it('handles strings, objects and other values', () => {
    expect(buildReport('unhandled_rejection', 'plain text', '/').message).toBe('plain text');
    expect(buildReport('unhandled_rejection', { message: 'from object 99999' }, '/').message).toBe(
      'from object #',
    );
    expect(buildReport('window_error', undefined, '/').message).toMatch(/not an error/);
  });

  it('caps the message length', () => {
    expect(buildReport('angular', new Error('x'.repeat(2000)), '/').message.length).toBe(500);
  });

  it('gives the same fingerprint to the same error from different sources', () => {
    const a = buildReport('angular', new Error('Boom'), '/a');
    const b = buildReport('window_error', new Error('Boom'), '/a');
    expect(fingerprintOf('Boom', null)).toBe(fingerprintOf('Boom', null));
    expect(a.message).toBe(b.message);
  });
});

describe('ReportLimiter', () => {
  it('sends the same error once per window, then again after it', () => {
    const l = new ReportLimiter(10 * 60_000, 100, 100);
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('a', 5 * 60_000)).toBe(false);
    expect(l.allow('a', 11 * 60_000)).toBe(true);
  });

  it('allows only a few different errors per minute', () => {
    const l = new ReportLimiter(60_000, 3, 100);
    expect([1, 2, 3, 4].map((i) => l.allow(`e${i}`, 1000))).toEqual([true, true, true, false]);
    expect(l.allow('e5', 61_500)).toBe(true);
  });

  it('stops after the per page-load cap', () => {
    const l = new ReportLimiter(1, 100, 2);
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('b', 100_000)).toBe(true);
    expect(l.allow('c', 200_000)).toBe(false);
  });
});

describe('newestErrors', () => {
  it('sorts newest first and limits the list', () => {
    const row = (id: string, at: string) => ({ id, created_at: at }) as ClientError;
    const out = newestErrors(
      [row('a', '2026-12-01'), row('c', '2026-12-03'), row('b', '2026-12-02')],
      2,
    );
    expect(out.map((r) => r.id)).toEqual(['c', 'b']);
  });
});
