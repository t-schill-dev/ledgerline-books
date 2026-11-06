const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd0 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

/** $1,234.56; with sign=true income gets "+" and expenses "−". */
export function money(n: number, sign = false): string {
  const s = usd.format(Math.abs(n));
  if (n < 0) return '−' + s;
  return sign && n > 0 ? '+' + s : s;
}

export function money0(n: number): string {
  return (n < 0 ? '−' : '') + usd0.format(Math.abs(n));
}

/** "Oct 22" from "2026-10-22". */
export function shortDate(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/** "Oct 22, 2026" from "2026-10-22". */
export function longDate(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Today as YYYY-MM-DD in local time. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Rounds to cents without floating-point drift. */
export function cents(n: number): number {
  return Math.round(n * 100) / 100;
}

/** "Today, 3:14 PM" or "Nov 4, 3:14 PM" from a timestamp, in local time. */
export function dateTime(ts: string, now = new Date()): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  const day = sameDay
    ? 'Today'
    : d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
      });
  return `${day}, ${time}`;
}
