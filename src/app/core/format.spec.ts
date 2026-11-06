import { cents, dateTime, money, money0, shortDate } from './format';

describe('format', () => {
  it('formats money with signs', () => {
    expect(money(1234.5)).toBe('$1,234.50');
    expect(money(-12, true)).toBe('−$12.00');
    expect(money(12, true)).toBe('+$12.00');
    expect(money0(-1234.56)).toBe('−$1,235');
  });

  it('formats dates without timezone shifts', () => {
    expect(shortDate('2026-01-01')).toBe('Jan 1');
  });

  it('rounds to cents', () => {
    expect(cents(0.1 + 0.2)).toBe(0.3);
  });

  it('labels timestamps relative to today', () => {
    const now = new Date(2026, 10, 6, 18, 0);
    expect(dateTime(new Date(2026, 10, 6, 15, 14).toISOString(), now)).toBe('Today, 3:14 PM');
    expect(dateTime(new Date(2026, 10, 4, 9, 5).toISOString(), now)).toBe('Nov 4, 9:05 AM');
    expect(dateTime(new Date(2025, 11, 30, 9, 5).toISOString(), now)).toBe('Dec 30, 2025, 9:05 AM');
  });
});
