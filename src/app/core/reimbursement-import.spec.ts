import { planGuide, readGuide } from './reimbursement-import';

const CSV = `Charge date,Vendor,Paid on card,Charge amount,Amount repaid,Repayment date,Repayment transfer (Mercury 7925),Status
2026-06-25,Squarespace,3475,30.00,30.00,2026-11-03,652.65,Reimbursed
2026-06-25,BetterLegal Inc,3475,128.00,128.00,2026-11-03,652.65,Reimbursed
2024-11-06,Back Market,1605,1726.92,0.00,,,Still owed to you
2026-01-01,Ghost,3475,9.99,9.99,2026-11-03,652.65,Reimbursed
`;
const accts = [
  { id: 'card', mask_last4: '3475' },
  { id: 'old', mask_last4: '1605' },
  { id: 'bank', mask_last4: '7925' },
];
const t = (id: string, account_id: string, txn_date: string, amount: number, name: string) => ({
  id,
  account_id,
  txn_date,
  amount,
  description_raw: name,
  payee_name: null,
  deleted_at: null,
});
const ledger = [
  t('e1', 'card', '2026-06-25', -30, 'SQUARESPACE INC'),
  t('e2', 'card', '2026-06-25', -128, 'BETTERLEGAL'),
  t('e3', 'old', '2024-11-06', -1726.92, 'BACK MARKET'),
  t('r1', 'bank', '2026-11-03', -652.65, 'Transfer to personal'),
];

describe('reimbursement guide', () => {
  it('reads the columns and the repayment account from the heading', () => {
    const g = readGuide(CSV);
    expect(g.errors).toEqual([]);
    expect(g.rows.length).toBe(4);
    expect(g.repaymentAccountLast4).toBe('7925');
    expect(g.rows[0]).toMatchObject({ cents: 3000, card: '3475', reimbursed: true });
    expect(g.rows[2].reimbursed).toBe(false);
  });

  it('links charges to the repayment row, leaves owed ones open, and reports misses', () => {
    const plan = planGuide(readGuide(CSV), ledger, accts);
    expect(plan.map((p) => p.outcome)).toEqual(['link', 'link', 'owed', 'no_expense']);
    expect(plan[0]).toMatchObject({ expenseId: 'e1', repaymentId: 'r1' });
    expect(plan[1]).toMatchObject({ expenseId: 'e2', repaymentId: 'r1' });
    expect(plan[2]).toMatchObject({ expenseId: 'e3', repaymentId: null });
  });

  it('marks a reimbursed charge with no repayment row in the books', () => {
    const plan = planGuide(readGuide(CSV), ledger.filter((x) => x.id !== 'r1'), accts);
    expect(plan[0].outcome).toBe('no_repayment');
  });

  it('refuses a file without the needed columns', () => {
    expect(readGuide('a,b\n1,2').errors.length).toBe(1);
  });
});
