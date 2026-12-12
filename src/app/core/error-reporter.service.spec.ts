import { TestBed } from '@angular/core/testing';
import { BACKEND, Backend } from './backend';
import { BooksStore } from './books.store';
import { ErrorReporter, ReportingErrorHandler } from './error-report';

function setup(mode: 'demo' | 'supabase', business: { id: string } | null) {
  const insert = vi.fn(async () => []);
  TestBed.configureTestingModule({
    providers: [
      { provide: BACKEND, useValue: { mode, insert } as unknown as Backend },
      { provide: BooksStore, useValue: { business: () => business } },
    ],
  });
  return { insert, reporter: TestBed.inject(ErrorReporter) };
}

describe('ErrorReporter', () => {
  beforeEach(() => vi.spyOn(console, 'info').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('only logs to the console in demo mode', async () => {
    const { insert, reporter } = setup('demo', { id: 'b1' });
    reporter.report('angular', new Error('demo failure'));
    await new Promise((r) => setTimeout(r));
    expect(insert).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalled();
  });

  it('writes a scrubbed row for a signed-in owner, once for a repeat', async () => {
    const { insert, reporter } = setup('supabase', { id: 'b1' });
    const err = new Error('Failed for ann@example.com');
    reporter.report('angular', err);
    reporter.report('window_error', err);
    await new Promise((r) => setTimeout(r));
    expect(insert).toHaveBeenCalledTimes(1);
    const [table, rows] = insert.mock.calls[0] as unknown as [string, Record<string, unknown>[]];
    expect(table).toBe('client_errors');
    expect(rows[0]['business_id']).toBe('b1');
    expect(rows[0]['message']).toBe('Failed for [email]');
    expect(JSON.stringify(rows)).not.toContain('ann@');
  });

  it('sends nothing before there is a business', async () => {
    const { insert, reporter } = setup('supabase', null);
    reporter.report('angular', new Error('too early'));
    await new Promise((r) => setTimeout(r));
    expect(insert).not.toHaveBeenCalled();
  });

  it('never throws, even when saving fails', async () => {
    const { insert, reporter } = setup('supabase', { id: 'b1' });
    insert.mockRejectedValueOnce(new Error('offline'));
    expect(() => reporter.report('angular', new Error('x'))).not.toThrow();
    await new Promise((r) => setTimeout(r));
  });

  it('listens for window errors and rejected promises', async () => {
    const { insert, reporter } = setup('supabase', { id: 'b1' });
    const handlers: Record<string, (e: unknown) => void> = {};
    reporter.install({
      addEventListener: (t: string, h: unknown) => (handlers[t] = h as never),
    } as never);
    handlers['error']({ error: new Error('boom one'), message: 'boom one' });
    handlers['error']({ error: null, message: '' }); // a failed image load: ignored
    handlers['unhandledrejection']({ reason: new Error('boom two') });
    await new Promise((r) => setTimeout(r));
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('the Angular handler reports and still logs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { insert } = setup('supabase', { id: 'b1' });
    const handler = TestBed.runInInjectionContext(() => new ReportingErrorHandler());
    handler.handleError(new Error('template failed'));
    await new Promise((r) => setTimeout(r));
    expect(console.error).toHaveBeenCalled();
    expect(insert).toHaveBeenCalledTimes(1);
  });
});
