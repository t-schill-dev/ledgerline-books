import {
  matchAccount,
  findPossibleDuplicate,
  guessColumns,
  isRecurring,
  parseAmount,
  parseCsv,
  parseDate,
  readRows,
  SAMPLE_CSV,
  reviewFlag,
} from './csv-import';

describe('csv import', () => {
  it('parses dates in common bank formats', () => {
    expect(parseDate('2026-10-22')).toBe('2026-10-22');
    expect(parseDate('10/22/2026')).toBe('2026-10-22');
    expect(parseDate('1/5/26')).toBe('2026-01-05');
    expect(parseDate('22.10.2026')).toBe('2026-10-22');
    expect(parseDate('nope')).toBeNull();
  });

  it('parses amounts with symbols, commas and parentheses', () => {
    expect(parseAmount('$1,234.56')).toBe(1234.56);
    expect(parseAmount('(12.00)')).toBe(-12);
    expect(parseAmount('12.00-')).toBe(-12);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });

  it('finds the header after preamble rows and guesses columns', () => {
    const csv = parseCsv(
      'Account: 4821\n\nDate,Description,Debit,Credit\n10/01/2026,FEE,12.00,\n10/02/2026,DEPOSIT,,100\n',
    );
    expect(csv.header).toEqual(['Date', 'Description', 'Debit', 'Credit']);
    const map = guessColumns(csv.header);
    expect(map).toMatchObject({ date: 0, description: 1, amount: null, debit: 2, credit: 3 });
    expect(readRows(csv, map).map((r) => r.amount)).toEqual([-12, 100]);
  });

  it('reads the sample file, flags bad rows and numbers repeats', () => {
    const csv = parseCsv(SAMPLE_CSV);
    const rows = readRows(csv, guessColumns(csv.header));
    expect(rows.length).toBe(9);
    expect(rows[1].amount).toBe(3300);
    expect(rows[8].error).toBe('Amount not readable');
    const twice = readRows(parseCsv('Date,Description,Amount\n1/1/26,X,-5\n1/1/26,X,-5\n'), {
      date: 0,
      description: 1,
      amount: 2,
      debit: null,
      credit: null,
      flipSign: false,
    });
    expect(twice[0].externalId).not.toBe(twice[1].externalId);
  });
});

describe('notes column', () => {
  it('finds a Notes column and reads it', () => {
    const csv = parseCsv(
      'Date,Vendor / Payee,Amount,Category,Notes\n12/01/2026,Cafe,-$5.00,Meals,"Lunch, 2 people"\n12/02/2026,Shop,-3,Meals,\n',
    );
    const map = guessColumns(csv.header);
    expect(map.notes).toBe(4);
    const rows = readRows(csv, map);
    expect(rows[0].notes).toBe('Lunch, 2 people');
    expect(rows[1].notes).toBeNull();
  });
  it('has no notes without the column', () => {
    const csv = parseCsv(SAMPLE_CSV);
    expect(guessColumns(csv.header).notes).toBeNull();
  });
});

describe('suggestions from values', () => {
  it('finds date and amount by their values when headers say nothing', () => {
    const csv = parseCsv('When,Who,Sum\n12/01/2026,Cafe,-5.00\n12/02/2026,Shop,"1,200.00"\n');
    const map = guessColumns(csv.header, csv.rows);
    expect(map.date).toBe(0);
    expect(map.amount).toBe(2);
    expect(map.description).toBe(1);
    expect(map.unsure).toEqual([]);
  });
  it('lists required fields it cannot place and leaves optional ones empty', () => {
    const csv = parseCsv('A,B,C\nx,y,z\nq,r,s\n');
    const map = guessColumns(csv.header, csv.rows);
    expect(map.unsure).toContain('date');
    expect(map.unsure).toContain('amount');
    expect(map.notes).toBeNull();
    expect(map.account).toBeNull();
  });
});

describe('account column', () => {
  const accts = [
    { id: 'a1', name: 'Business checking', mask_last4: '7925' },
    { id: 'a2', name: 'Personal card', mask_last4: '1605' },
    { id: 'a3', name: 'Mercury card', mask_last4: null },
  ];
  it('matches by name, last 4 digits, or a name inside the text', () => {
    expect(matchAccount('Business checking', accts)).toBe('a1');
    expect(matchAccount('1605', accts)).toBe('a2');
    expect(matchAccount('ACH 7925', accts)).toBe('a1');
    expect(matchAccount('acct 000012347925', accts)).toBe('a1');
    expect(matchAccount('Mercury card (Saige)', accts)).toBe('a3');
  });
  it('returns null for blank, unknown or ambiguous text', () => {
    expect(matchAccount('', accts)).toBeNull();
    expect(matchAccount(null, accts)).toBeNull();
    expect(matchAccount('Bilt (Saige)', accts)).toBeNull();
    expect(matchAccount('card', accts)).toBeNull();
  });
  it('reads account, paid from and extra notes from tracker headers', () => {
    const csv = parseCsv(
      'Date,Vendor / Payee,Amount,Business Purpose,Paid From,Card / Account (last 4),Notes\n12/01/2026,Cafe,-$5.00,Lunch,Personal,1605,Tip incl.\n',
    );
    const map = guessColumns(csv.header);
    expect(map.account).toBe(5);
    expect(map.paidFrom).toBe(4);
    const [row] = readRows(csv, map);
    expect(row.accountText).toBe('1605');
    expect(row.paidPersonally).toBe(true);
    expect(row.notes).toBe('Tip incl. · Business Purpose: Lunch');
  });
});

describe('possible duplicates', () => {
  const t = (date: string, amount: number, account = 'a1') => ({
    account_id: account,
    txn_date: date,
    amount,
    description_raw: 'X',
    payee_name: null,
  });

  it('flags the same amount in the same account on any date', () => {
    const hit = findPossibleDuplicate({ date: '2026-12-20', amount: -46.12 }, 'a1', [
      t('2026-03-02', -46.12),
    ]);
    expect(hit?.date).toBe('2026-03-02');
  });

  it('ignores other amounts and other accounts', () => {
    const rows = [t('2026-12-01', -46.13), t('2026-12-01', -46.12, 'a2')];
    expect(findPossibleDuplicate({ date: '2026-12-20', amount: -46.12 }, 'a1', rows)).toBeNull();
  });

  it('does not flag a monthly charge', () => {
    const rows = [t('2026-09-15', -59.99), t('2026-10-15', -59.99)];
    expect(findPossibleDuplicate({ date: '2026-11-15', amount: -59.99 }, 'a1', rows)).toBeNull();
  });

  it('still flags two matches that are not on a schedule', () => {
    const rows = [t('2026-09-15', -59.99), t('2026-10-02', -59.99)];
    expect(
      findPossibleDuplicate({ date: '2026-11-15', amount: -59.99 }, 'a1', rows),
    ).not.toBeNull();
  });

  it('needs at least two earlier matches to call a charge recurring', () => {
    expect(isRecurring(['2026-10-15'], '2026-11-15')).toBe(false);
    expect(isRecurring(['2026-09-15', '2026-10-15'], '2026-11-16')).toBe(true);
    expect(isRecurring(['2026-10-15', '2026-10-15'], '2026-11-15')).toBe(false);
  });
});

describe('recurring marker', () => {
  it('does not warn when an earlier match is marked recurring', () => {
    const rows = [
      {
        account_id: 'a1',
        txn_date: '2026-03-02',
        amount: -20,
        description_raw: 'GYM',
        payee_name: null,
        is_recurring: true,
      },
    ];
    expect(findPossibleDuplicate({ date: '2026-12-20', amount: -20 }, 'a1', rows)).toBeNull();
  });
});

describe('reviewFlag', () => {
  const k = (id: string, date: string, extra: object = {}) => ({
    id,
    account_id: 'a',
    txn_date: date,
    amount: -500,
    description_raw: 'Madison Bicycle Shop',
    payee_name: null,
    ...extra,
  });
  it('calls a monthly repeat recurring', () => {
    const f = reviewFlag({ id: 'n', date: '2026-12-19', amount: -500 }, 'a', [
      k('o', '2026-11-19'),
    ]);
    expect(f?.kind).toBe('recurring');
  });
  it('calls an off-schedule repeat a possible duplicate', () => {
    const f = reviewFlag({ id: 'n', date: '2026-12-08', amount: -500 }, 'a', [
      k('o', '2026-11-19'),
    ]);
    expect(f?.kind).toBe('duplicate');
  });
  it('ignores itself, other accounts and other amounts', () => {
    expect(
      reviewFlag({ id: 'n', date: '2026-12-19', amount: -500 }, 'a', [k('n', '2026-11-19')]),
    ).toBeNull();
    expect(
      reviewFlag({ id: 'n', date: '2026-12-19', amount: -500 }, 'b', [k('o', '2026-11-19')]),
    ).toBeNull();
    expect(
      reviewFlag({ id: 'n', date: '2026-12-19', amount: -40 }, 'a', [k('o', '2026-11-19')]),
    ).toBeNull();
  });
  it('ignores the same amount from a different merchant', () => {
    const f = reviewFlag(
      { id: 'n', date: '2026-12-25', amount: -500 },
      'a',
      [k('o', '2026-12-20', { description_raw: 'Tectra Inc', is_recurring: true })],
      'United Airlines',
    );
    expect(f).toBeNull();
  });
  it('treats one the owner marked recurring as recurring', () => {
    const f = reviewFlag({ id: 'n', date: '2026-12-08', amount: -500 }, 'a', [
      k('o', '2026-11-19', { is_recurring: true }),
    ]);
    expect(f?.kind).toBe('recurring');
  });
});
