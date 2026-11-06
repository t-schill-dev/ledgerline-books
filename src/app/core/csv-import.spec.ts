import { guessColumns, parseAmount, parseCsv, parseDate, readRows, SAMPLE_CSV } from './csv-import';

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
