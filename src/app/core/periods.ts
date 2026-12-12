import { PeriodClose } from './models';

/** Rules for closing the books. The database enforces the same rules (close_period). */

function utc(iso: string): Date {
  return new Date(iso + 'T00:00:00Z');
}

/** Last day of the month that contains `iso`. */
export function monthEnd(iso: string): string {
  const d = utc(iso);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

/** Last day of the month after the one that contains `iso`. */
export function nextMonthEnd(iso: string): string {
  const d = utc(iso);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).toISOString().slice(0, 10);
}

/** "March 2026" from "2026-03-31". */
export function monthLabel(iso: string): string {
  return utc(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** True when a transaction dated `txnDate` is locked by the closed date. */
export function isLocked(txnDate: string, closedThrough: string | null | undefined): boolean {
  return !!closedThrough && txnDate <= closedThrough;
}

/** The sentence shown when a locked transaction is changed. Matches the database message. */
export function lockedMessage(closedThrough: string): string {
  return `Books are closed through ${closedThrough}; reopen the period to change this transaction`;
}

/**
 * The month that can be closed next: the one after the closed date, or, with nothing
 * closed yet, the month of the oldest transaction. Null when there is nothing to close.
 */
export function nextToClose(
  closedThrough: string | null,
  oldestTxnDate: string | null,
  today: string,
): string | null {
  const next = closedThrough
    ? nextMonthEnd(closedThrough)
    : oldestTxnDate && monthEnd(oldestTxnDate);
  return next && next <= today ? next : null;
}

/** Why `through` cannot be closed, in plain words, or null when it can. */
export function closeProblem(opts: {
  through: string;
  closedThrough: string | null;
  today: string;
  waiting: number;
}): string | null {
  const { through, closedThrough, today, waiting } = opts;
  if (through !== monthEnd(through)) return 'Pick the last day of a month';
  if (through > today) return 'That month has not ended yet';
  if (closedThrough) {
    if (through <= closedThrough) return `Books are already closed through ${closedThrough}`;
    const expected = nextMonthEnd(closedThrough);
    if (through !== expected)
      return `Close the months in order. The next month to close ends ${expected}`;
  }
  if (waiting > 0) return `${waiting} transaction(s) in this period still need review`;
  return null;
}

/** The close that "Reopen" undoes (the latest still closed) and the date the books go back to. */
export function reopenTarget(closes: PeriodClose[]): {
  latest: PeriodClose | null;
  backTo: string | null;
} {
  const open = closes
    .filter((c) => !c.reopened_at)
    .sort(
      (a, b) => b.period_end.localeCompare(a.period_end) || b.closed_at.localeCompare(a.closed_at),
    );
  return { latest: open[0] ?? null, backTo: open[1]?.period_end ?? null };
}
