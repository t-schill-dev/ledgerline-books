import { cents, money, money0, shortDate } from './format';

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
});
