import { ErrorHandler, inject, Injectable, Injector } from '@angular/core';
import { APP_CONFIG } from './app-config';
import { BACKEND } from './backend';
import { BooksStore } from './books.store';
import { ClientError } from './models';

export type ErrorSource = ClientError['source'];

/** What gets sent: no transaction contents, names, emails or ids. */
export interface ErrorReport {
  source: ErrorSource;
  message: string;
  stack: string | null;
  route: string | null;
  fingerprint: string;
}

const MAX_MESSAGE = 500;
const MAX_STACK = 4000;

/**
 * Removes anything that could be personal or a transaction detail from an error message:
 * emails, ids, numbers (amounts, account numbers), and the values a database error quotes
 * ("Key (name)=(Acme) already exists").
 */
export function scrubText(text: string): string {
  return text
    .replace(/\([^()]*\)=\([^()]*\)/g, '(…)=(…)')
    .replace(/[^\s@'"<>]+@[^\s@'"<>]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[id]')
    .replace(/\$\s?[\d,.]+/g, '[amount]')
    .replace(/\d{3,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keeps only "at fn (file.js:line:col)" per line: no origins, queries or hashes. */
export function scrubStack(stack: string): string {
  return stack
    .split('\n')
    .slice(0, 12)
    .map((line) =>
      line
        .replace(/https?:\/\/[^\s)]*\/([^/\s)?#]+)(?:[?#][^\s)]*)?/g, '$1')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .map((line) => scrubText(line).replace(/#/g, '0'))
    .join('\n')
    .slice(0, MAX_STACK);
}

/** The page path with ids and numbers replaced, and no query string or hash. */
export function scrubRoute(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? '';
  return clean
    .split('/')
    .map((seg) => (/^[0-9a-f-]{8,}$/i.test(seg) || /^\d+$/.test(seg) ? ':id' : seg))
    .join('/')
    .slice(0, 200);
}

/** A short stable key for "the same error": the message and the first stack line. */
export function fingerprintOf(message: string, stack: string | null): string {
  const key = `${message}|${stack?.split('\n')[0] ?? ''}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Turns anything that was thrown into a safe report. */
export function buildReport(source: ErrorSource, thrown: unknown, path: string): ErrorReport {
  let rawMessage = 'Something was thrown that is not an error';
  let rawStack: string | null = null;
  if (thrown instanceof Error) {
    rawMessage = thrown.message || thrown.name;
    rawStack = thrown.stack ?? null;
  } else if (typeof thrown === 'string') {
    rawMessage = thrown;
  } else if (thrown && typeof thrown === 'object' && typeof (thrown as any).message === 'string') {
    rawMessage = (thrown as { message: string }).message;
  }
  const message = scrubText(rawMessage).slice(0, MAX_MESSAGE) || 'Unknown error';
  // Browsers put the message first in the stack; drop it, the message is kept separately.
  const stack = rawStack ? scrubStack(rawStack.split('\n').slice(1).join('\n')) || null : null;
  return {
    source,
    message,
    stack,
    route: scrubRoute(path) || null,
    fingerprint: fingerprintOf(message, stack),
  };
}

/**
 * Decides which reports get sent: the same error once per window, a small number per
 * minute, and a cap per page load, so a loop of errors can't flood the table.
 */
export class ReportLimiter {
  private readonly seen = new Map<string, number>();
  private readonly sentAt: number[] = [];
  private total = 0;

  constructor(
    private readonly dedupeMs: number = APP_CONFIG.errorDedupeMinutes * 60_000,
    private readonly perMinute: number = APP_CONFIG.errorsPerMinute,
    private readonly perSession: number = APP_CONFIG.errorsPerSession,
  ) {}

  allow(fingerprint: string, now = Date.now()): boolean {
    const last = this.seen.get(fingerprint);
    if (last !== undefined && now - last < this.dedupeMs) return false;
    if (this.total >= this.perSession) return false;
    while (this.sentAt.length && now - this.sentAt[0] >= 60_000) this.sentAt.shift();
    if (this.sentAt.length >= this.perMinute) return false;
    this.seen.set(fingerprint, now);
    this.sentAt.push(now);
    this.total++;
    return true;
  }
}

/**
 * Sends error reports to public.client_errors for the signed-in owner. In demo mode
 * (and before sign-in) it only writes to the console. It never throws.
 */
@Injectable({ providedIn: 'root' })
export class ErrorReporter {
  private readonly injector = inject(Injector);
  private readonly limiter = new ReportLimiter();
  private installed = false;

  /** Listens for errors and unhandled promise failures that Angular doesn't see. */
  install(target: Pick<Window, 'addEventListener'> = window): void {
    if (this.installed) return;
    this.installed = true;
    target.addEventListener('error', (e) => {
      const { error, message } = e as ErrorEvent;
      // A failed image or script load has no error and no message; the browser's
      // harmless "ResizeObserver loop" notice is not a bug.
      if (!error && (!message || message.startsWith('ResizeObserver loop'))) return;
      this.report('window_error', error ?? message);
    });
    target.addEventListener('unhandledrejection', (e) =>
      this.report('unhandled_rejection', (e as PromiseRejectionEvent).reason),
    );
  }

  report(source: ErrorSource, thrown: unknown): void {
    try {
      const path = typeof location === 'undefined' ? '' : location.pathname;
      const report = buildReport(source, thrown, path);
      void this.send(report);
    } catch {
      // Reporting must never cause another error.
    }
  }

  private async send(report: ErrorReport): Promise<void> {
    try {
      const backend = this.injector.get(BACKEND);
      if (backend.mode === 'demo') {
        console.info('[error report, demo mode: not sent]', report.source, report.message);
        return;
      }
      const business = this.injector.get(BooksStore).business();
      if (!business) return; // not signed in yet, nowhere safe to write
      if (!this.limiter.allow(report.fingerprint)) return;
      await backend.insert('client_errors', [
        {
          business_id: business.id,
          source: report.source,
          message: report.message,
          stack: report.stack,
          route: report.route,
          user_agent: typeof navigator === 'undefined' ? null : navigator.userAgent.slice(0, 300),
          fingerprint: report.fingerprint,
        },
      ]);
    } catch {
      // The report could not be saved. Nothing more to do.
    }
  }
}

/** Angular's error handler: logs to the console like the default, then reports. */
@Injectable()
export class ReportingErrorHandler implements ErrorHandler {
  private readonly reporter = inject(ErrorReporter);

  handleError(error: unknown): void {
    console.error(error);
    this.reporter.report('angular', error);
  }
}
