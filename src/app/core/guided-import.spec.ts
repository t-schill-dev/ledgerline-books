import {
  coveredByFeed,
  looksLikeTestData,
  feedCoverage,
  signSummary,
  stepStates,
  suggestLinks,
  suggestTransferPairs,
  ImportFacts,
} from './guided-import';

const acct = (id: string, mask: string | null, conn: string | null = null, active = true) => ({
  id,
  name: id,
  mask_last4: mask,
  bank_connection_id: conn,
  is_active: active,
});
const t = (id: string, account_id: string, txn_date: string, amount: number, extra = {}) => ({
  id,
  account_id,
  txn_date,
  amount,
  deleted_at: null,
  excluded_at: null,
  category_id: null,
  is_split: false,
  ...extra,
});

describe('feed coverage', () => {
  it('starts at the first live bank-feed row of a feed account', () => {
    const cov = feedCoverage(
      [
        { id: 'a', bank_connection_id: 'c' },
        { id: 'm', bank_connection_id: null },
      ],
      [
        { account_id: 'a', txn_date: '2026-10-05', source: 'bank_feed', deleted_at: null },
        { account_id: 'a', txn_date: '2026-09-01', source: 'upload', deleted_at: null },
        { account_id: 'a', txn_date: '2026-08-01', source: 'bank_feed', deleted_at: '2026-12-01' },
        { account_id: 'm', txn_date: '2026-01-01', source: 'bank_feed', deleted_at: null },
      ],
    );
    expect(cov.get('a')).toBe('2026-10-05');
    expect(cov.has('m')).toBe(false);
  });

  it('covers rows on or after the first feed day only', () => {
    const cov = new Map([['a', '2026-10-05']]);
    expect(coveredByFeed(cov, 'a', '2026-10-04')).toBe(false);
    expect(coveredByFeed(cov, 'a', '2026-10-05')).toBe(true);
    expect(coveredByFeed(cov, 'a', '2026-12-01')).toBe(true);
    expect(coveredByFeed(cov, 'b', '2026-12-01')).toBe(false);
    expect(coveredByFeed(cov, 'a', null)).toBe(false);
  });
});

describe('sign summary', () => {
  it('flags a card file with more money in than out', () => {
    const rows = [10, 20, 30, 40, -5].map((amount) => ({ amount }));
    expect(signSummary(rows, true)).toEqual({ out: 1, in: 4, looksUpsideDown: true });
    expect(signSummary(rows, false).looksUpsideDown).toBe(false);
  });
  it('does not warn on tiny files', () => {
    expect(signSummary([{ amount: 5 }, { amount: 6 }], true).looksUpsideDown).toBe(false);
  });
});

describe('link suggestions', () => {
  it('pairs a hand-made account with the bank account of the same last 4', () => {
    const r = suggestLinks([acct('m1', '1234'), acct('f1', '1234', 'c1'), acct('m2', '9999'), acct('f2', '8888', 'c1')]);
    expect(r).toEqual([{ manualId: 'm1', feedId: 'f1' }]);
  });
  it('skips ambiguous matches and closed accounts', () => {
    expect(suggestLinks([acct('m1', '1234'), acct('f1', '1234', 'c1'), acct('f2', '1234', 'c2')])).toEqual([]);
    expect(suggestLinks([acct('m1', '1234'), acct('m2', '1234'), acct('f1', '1234', 'c1')])).toEqual([]);
    expect(suggestLinks([acct('m1', '1234', null, false), acct('f1', '1234', 'c1')])).toEqual([]);
  });
});

describe('transfer pairs', () => {
  it('pairs opposite amounts in different accounts within 3 days', () => {
    const r = suggestTransferPairs(
      [t('o', 'a', '2026-10-01', -3000), t('i', 'b', '2026-10-03', 3000)],
      new Set(),
    );
    expect(r).toEqual([{ outId: 'o', inId: 'i', amount: 3000, outDate: '2026-10-01', inDate: '2026-10-03' }]);
  });
  it('ignores the same account, far dates and different amounts', () => {
    expect(suggestTransferPairs([t('o', 'a', '2026-10-01', -5), t('i', 'a', '2026-10-01', 5)], new Set())).toEqual([]);
    expect(suggestTransferPairs([t('o', 'a', '2026-10-01', -5), t('i', 'b', '2026-10-05', 5)], new Set())).toEqual([]);
    expect(suggestTransferPairs([t('o', 'a', '2026-10-01', -5), t('i', 'b', '2026-10-01', 6)], new Set())).toEqual([]);
  });
  it('uses each row once and prefers the closest dates', () => {
    const r = suggestTransferPairs(
      [
        t('o1', 'a', '2026-10-01', -100),
        t('o2', 'a', '2026-10-10', -100),
        t('i1', 'b', '2026-10-02', 100),
        t('i2', 'b', '2026-10-10', 100),
      ],
      new Set(),
    );
    expect(r.map((p) => [p.outId, p.inId])).toEqual([
      ['o1', 'i1'],
      ['o2', 'i2'],
    ]);
  });
  it('one out with two possible ins pairs only one', () => {
    const r = suggestTransferPairs(
      [t('o', 'a', '2026-10-01', -100), t('i1', 'b', '2026-10-01', 100), t('i2', 'c', '2026-10-02', 100)],
      new Set(),
    );
    expect(r).toHaveLength(1);
    expect(r[0].inId).toBe('i1');
  });
  it('leaves out deleted, excluded, split and already-filed transfers', () => {
    const ids = new Set(['tr']);
    const r = suggestTransferPairs(
      [
        t('o', 'a', '2026-10-01', -100, { category_id: 'tr' }),
        t('i', 'b', '2026-10-01', 100),
        t('o2', 'a', '2026-10-01', -50, { deleted_at: 'x' }),
        t('i2', 'b', '2026-10-01', 50),
        t('o3', 'a', '2026-10-01', -60, { is_split: true }),
        t('i3', 'b', '2026-10-01', 60),
      ],
      ids,
    );
    expect(r).toEqual([]);
  });
});

describe('step states', () => {
  const base: ImportFacts = {
    backupDone: false,
    testDataLeft: false,
    accountsConfirmed: false,
    feedAccountsMissing: 0,
    banksStepDone: false,
    filesStepDone: false,
    checkStepDone: false,
  };
  it('only the first step is open at the start, and later ones say why not', () => {
    const s = stepStates(base);
    expect(s[0].lockedReason).toBe('');
    expect(s[1].lockedReason).toMatch(/backup/i);
    expect(s[2].lockedReason).not.toBe('');
  });
  it('test data blocks step 2 even after a backup', () => {
    const s = stepStates({ ...base, backupDone: true, testDataLeft: true });
    expect(s[1].lockedReason).toMatch(/test data/i);
  });
  it('opens steps in order', () => {
    const s = stepStates({ ...base, backupDone: true, accountsConfirmed: true });
    expect(s[1].lockedReason).toBe('');
    expect(s[2].lockedReason).toBe('');
    expect(s[3].lockedReason).not.toBe('');
  });
  it('a missing bank feed keeps step 3 open and step 4 locked', () => {
    const s = stepStates({ ...base, backupDone: true, accountsConfirmed: true, feedAccountsMissing: 1, banksStepDone: true });
    expect(s[2].done).toBe(false);
    expect(s[3].lockedReason).not.toBe('');
  });
});

describe('test data hint', () => {
  it('flags Plaid sandbox banks and accounts', () => {
    expect(looksLikeTestData([], [{ institution_name: 'First Platypus Bank' }])).toBe(true);
    expect(looksLikeTestData([{ name: 'Plaid Checking ••0000', institution_name: null }], [])).toBe(true);
  });
  it('leaves real banks alone', () => {
    expect(
      looksLikeTestData([{ name: 'Business Checking', institution_name: 'Chase' }], [{ institution_name: 'Chase' }]),
    ).toBe(false);
  });
});
