import { CategorizationRule, Transaction } from './models';

export interface Suggestion {
  category_id: string;
  source: 'rule' | 'past_match';
  reason: string;
  rule_id: string | null;
  auto_accept: boolean;
  business_use_pct: number | null;
}

type TxnLike = Pick<Transaction, 'account_id' | 'amount' | 'description_raw' | 'payee_name'>;

/** Lowercase, drop store numbers, card digits and punctuation: "SHELL OIL 57442" -> "shell oil". */
export function normalize(text: string | null | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/[#*]/g, ' ')
    .replace(/\d+/g, ' ')
    .replace(/[^a-z&\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ruleMatches(rule: CategorizationRule, t: TxnLike): boolean {
  if (rule.account_id && rule.account_id !== t.account_id) return false;
  const value = rule.match_value.trim();
  if (rule.match_field === 'amount') {
    const [lo, hi] = value.split(/\s*(?:\.\.|-|to)\s*/).map(Number);
    const amt = Math.abs(t.amount);
    return rule.match_operator === 'between' ? amt >= lo && amt <= (hi ?? lo) : amt === lo;
  }
  const subject = (rule.match_field === 'payee' ? t.payee_name : t.description_raw) ?? '';
  const s = subject.toLowerCase();
  const v = value.toLowerCase();
  switch (rule.match_operator) {
    case 'equals':
      return s.trim() === v;
    case 'starts_with':
      return s.trim().startsWith(v);
    case 'regex':
      try {
        return new RegExp(value, 'i').test(subject);
      } catch {
        return false;
      }
    default:
      return v.length > 0 && s.includes(v);
  }
}

export function describeRule(rule: CategorizationRule): string {
  const field = {
    payee: 'Payee',
    description: 'Bank description',
    amount: 'Amount',
    account: 'Account',
  }[rule.match_field];
  const op = {
    contains: 'contains',
    equals: 'is',
    starts_with: 'starts with',
    regex: 'matches',
    between: 'is between',
  }[rule.match_operator];
  return `${field} ${op} "${rule.match_value}"`;
}

/**
 * Free categorization: the first matching rule by priority, otherwise the category
 * last used for the same merchant. Returns null when neither applies.
 */
export function suggest(
  t: TxnLike,
  rules: CategorizationRule[],
  history: Pick<
    Transaction,
    'payee_name' | 'description_raw' | 'category_id' | 'review_status' | 'txn_date' | 'amount'
  >[],
): Suggestion | null {
  const rule = [...rules]
    .sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at))
    .find((r) => ruleMatches(r, t));
  if (rule) {
    return {
      category_id: rule.set_category_id,
      source: 'rule',
      reason: `Matches your rule: ${describeRule(rule)}.`,
      rule_id: rule.id,
      auto_accept: rule.auto_accept,
      business_use_pct: rule.set_business_use_pct,
    };
  }
  const key = normalize(t.payee_name) || normalize(t.description_raw);
  if (!key) return null;
  const past = history
    .filter((h) => h.review_status === 'reviewed' && h.category_id)
    .filter((h) => (normalize(h.payee_name) || normalize(h.description_raw)) === key)
    // Money out and money in are different things: an expense never borrows an income category.
    .filter((h) => Math.sign(h.amount) === Math.sign(t.amount))
    .sort((a, b) => b.txn_date.localeCompare(a.txn_date))[0];
  if (!past) return null;
  return {
    category_id: past.category_id!,
    source: 'past_match',
    reason: `Same merchant as ${past.payee_name || past.description_raw} on ${past.txn_date}.`,
    rule_id: null,
    auto_accept: false,
    business_use_pct: null,
  };
}

/** Turns a bank description into a readable payee: "SQ *KINKOS PRINT 4471" -> "Kinkos Print". */
export function payeeFromDescription(desc: string): string {
  const cleaned = desc
    .replace(/^(SQ|TST|PAYPAL|POS|ACH|DEBIT|PURCHASE|CHECKCARD|SP)\s*\*?\s*/i, '')
    .replace(/\*.*$/, '')
    .replace(/\b(\d[\d-]*|#\S+|[A-Z]{2}\s*$)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || desc)
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 60);
}
