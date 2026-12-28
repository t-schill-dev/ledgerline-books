import { CategorizationRule } from './models';
import { normalize, payeeFromDescription, ruleMatches, suggest } from './categorize';

const rule = (r: Partial<CategorizationRule>): CategorizationRule => ({
  id: 'r1',
  business_id: 'b',
  priority: 100,
  match_field: 'description',
  match_operator: 'contains',
  match_value: '',
  account_id: null,
  set_category_id: 'cat',
  set_business_use_pct: null,
  auto_accept: false,
  created_by: 'user',
  times_applied: 0,
  created_at: '2026-01-01T00:00:00Z',
  ...r,
});
const txn = {
  account_id: 'a1',
  amount: -45.12,
  description_raw: 'SHELL OIL 57442',
  payee_name: 'Shell',
};

describe('categorize', () => {
  it('normalizes merchant text', () => {
    expect(normalize('SHELL OIL 57442')).toBe('shell oil');
    expect(normalize('SQ *KINKOS PRINT 4471')).toBe('sq kinkos print');
  });

  it('matches rules by field, operator and account', () => {
    expect(ruleMatches(rule({ match_value: 'shell oil' }), txn)).toBe(true);
    expect(
      ruleMatches(
        rule({ match_field: 'payee', match_operator: 'equals', match_value: 'shell' }),
        txn,
      ),
    ).toBe(true);
    expect(ruleMatches(rule({ match_value: 'shell', account_id: 'other' }), txn)).toBe(false);
    expect(
      ruleMatches(
        rule({ match_field: 'amount', match_operator: 'between', match_value: '40..50' }),
        txn,
      ),
    ).toBe(true);
    expect(ruleMatches(rule({ match_operator: 'regex', match_value: '(' }), txn)).toBe(false);
  });

  it('prefers the highest-priority rule, then past matches', () => {
    const rules = [
      rule({ id: 'low', priority: 200, match_value: 'shell', set_category_id: 'x' }),
      rule({ id: 'hi', priority: 10, match_value: 'shell', set_category_id: 'car' }),
    ];
    expect(suggest(txn, rules, [])?.category_id).toBe('car');
    const history = [
      {
        payee_name: 'Shell',
        description_raw: 'SHELL OIL 11111',
        category_id: 'car',
        review_status: 'reviewed' as const,
        txn_date: '2026-01-02',
        amount: -30,
      },
      {
        payee_name: 'Shell',
        description_raw: 'SHELL OIL 22222',
        category_id: 'old',
        review_status: 'reviewed' as const,
        txn_date: '2025-12-01',
        amount: -30,
      },
    ];
    const s = suggest(txn, [], history);
    expect(s?.source).toBe('past_match');
    expect(s?.category_id).toBe('car');
    expect(
      suggest({ ...txn, payee_name: 'New Vendor', description_raw: 'NEW VENDOR' }, [], history),
    ).toBeNull();
  });

  it('does not suggest an income category for money out', () => {
    const history = [
      {
        payee_name: 'United Airlines',
        description_raw: 'United Airlines',
        category_id: 'sales',
        review_status: 'reviewed' as const,
        txn_date: '2026-12-08',
        amount: 500,
      },
    ];
    const out = {
      account_id: 'a1',
      amount: -500,
      description_raw: 'United Airlines',
      payee_name: 'United Airlines',
    };
    expect(suggest(out, [], history)).toBeNull();
    expect(suggest({ ...out, amount: 500 }, [], history)?.category_id).toBe('sales');
  });

  it('cleans payee names from bank descriptions', () => {
    expect(payeeFromDescription('SQ *KINKOS PRINT 4471')).toBe('Kinkos Print');
    expect(payeeFromDescription('SHELL OIL 57442')).toBe('Shell Oil');
  });
});
