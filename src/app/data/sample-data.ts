import { BooksStore } from '../core/books.store';
import { cents } from '../core/format';
import { Account, BankConnection, Transaction } from '../core/models';

/**
 * Demo-mode sample year for a training and consulting business: client deposits,
 * subscriptions, travel, contractor payments, owner draws and a few items to review.
 * Returns the number of transactions added.
 */
export async function loadSampleData(store: BooksStore): Promise<number> {
  const checking = await ensureAccount(store, 'checking', {
    name: 'Business Checking',
    institution_name: 'First Coast Bank',
    mask_last4: '4821',
    opening_balance: 18500,
  });
  const savings = await ensureAccount(store, 'savings', {
    name: 'Tax Reserve Savings',
    institution_name: 'First Coast Bank',
    mask_last4: '0937',
    opening_balance: 6000,
  });
  const card = await ensureAccount(store, 'credit_card', {
    name: 'Business Credit Card',
    institution_name: 'Harbor Card Services',
    mask_last4: '5512',
    opening_balance: 0,
  });

  await sampleConnections(store, [checking, savings], [card]);

  const cat = (code: string) => store.categoryByCode().get(code)!.id;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const year = new Date().getFullYear();
  const lastMonth = Math.max(1, new Date().getMonth());
  const rows: Partial<Transaction>[] = [];
  let n = 0;
  const add = (
    date: string,
    account: Account,
    amount: number,
    desc: string,
    payee: string,
    code: string,
  ) =>
    rows.push({
      txn_date: date,
      account_id: account.id,
      amount: cents(amount),
      description_raw: desc,
      payee_name: payee,
      category_id: cat(code),
      business_use_pct: code === 'phone_internet' ? 50 : 100,
      review_status: 'reviewed',
      source: 'upload',
      external_id: `sample-${++n}`,
    });

  const clients = [
    ['Northside School District', 'NSD'],
    ['Brightway Logistics', 'BRIGHTWAY'],
    ['Acme Health Partners', 'ACME HLTH'],
    ['City of Riverton', 'RIVERTON'],
  ];
  for (let m = 1; m <= lastMonth; m++) {
    const D = (d: number) => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    for (let i = 0; i < 2 + Math.floor(rnd() * 3); i++) {
      const c = clients[Math.floor(rnd() * clients.length)];
      add(
        D(3 + i * 7),
        checking,
        1200 + Math.round(rnd() * 30) * 110,
        `ACH DEPOSIT ${c[1]} INV-${2600 + n}`,
        c[0],
        'revenue',
      );
    }
    add(D(2), card, -15.99, 'ZOOM.US 888-799-9666 CA', 'Zoom', 'software');
    add(D(4), card, -14, 'GOOGLE *WORKSPACE', 'Google Workspace', 'software');
    add(D(12), checking, -85, 'VERIZON WIRELESS PAYMENT', 'Verizon', 'phone_internet');
    add(D(28), checking, -12, 'MONTHLY SERVICE FEE', 'First Coast Bank', 'bank_fees');
    add(D(15), checking, -3000, 'ONLINE TRANSFER TO PERSONAL CHK', 'Owner', 'owner_draw');
    add(D(16), checking, -1000, 'TRANSFER TO SAVINGS ••0937', 'Tax Reserve Savings', 'transfer');
    add(D(16), savings, 1000, 'TRANSFER FROM CHECKING ••4821', 'Business Checking', 'transfer');
    add(
      D(20),
      card,
      -(18 + Math.round(rnd() * 60)),
      `STAPLES 00${1100 + m}`,
      'Staples',
      'supplies',
    );
    add(D(27), checking, -(95 + Math.round(rnd() * 6) * 10), 'SHELL OIL 57442', 'Shell', 'car');
    if (m % 2 === 0)
      add(
        D(18),
        card,
        -(120 + Math.round(rnd() * 10) * 15),
        `LINKEDIN ADS 7720${m}`,
        'LinkedIn',
        'advertising',
      );
    if (m % 3 === 1) add(D(10), checking, -210, 'HISCOX INSURANCE PREM', 'Hiscox', 'insurance');
    if (m % 2 === 1)
      add(
        D(22),
        checking,
        -(600 + Math.round(rnd() * 4) * 50),
        'ZELLE TO JORDAN LEE DESIGN',
        'Jordan Lee Design',
        'contract_labor',
      );
    if (m % 3 === 0) {
      add(
        D(11),
        card,
        -(240 + Math.round(rnd() * 120)),
        `DELTA AIR 006${m}`,
        'Delta Air Lines',
        'travel',
      );
      add(
        D(12),
        card,
        -(42 + Math.round(rnd() * 30)),
        'OLIVE & VINE BISTRO',
        'Olive & Vine Bistro',
        'meals',
      );
    }
    if ([4, 6, 9].includes(m))
      add(
        D(15),
        checking,
        -2400,
        `IRS USATAXPYMT ${year} Q${m === 4 ? 1 : m === 6 ? 2 : 3}`,
        'IRS',
        'estimated_tax',
      );
  }
  await store.addTransactions(rows);

  // A few new items waiting in Review; rules and past matches suggest what they can.
  const lm = String(lastMonth).padStart(2, '0');
  const waiting: [Account, number, string, string][] = [
    [checking, -129, 'SQ *KINKOS PRINT 4471', 'FedEx Office'],
    [checking, 3850, 'ACH DEPOSIT BRIGHTWAY INV-2731', 'Brightway Logistics'],
    [checking, -64.18, 'TST* HARBOR GRILL', 'Harbor Grill'],
    [card, -15.99, 'ZOOM.US 888-799-9666 CA', 'Zoom'],
    [checking, -48.5, 'AMAZON MKTPL*2K19B7', 'Amazon'],
    [checking, -700, 'ZELLE TO JORDAN LEE DESIGN', 'Jordan Lee Design'],
  ];
  await store.addTransactions(
    waiting.map(([a, amt, desc, payee], i) => ({
      txn_date: `${year}-${lm}-${String(20 + i).padStart(2, '0')}`,
      account_id: a.id,
      amount: amt,
      description_raw: desc,
      payee_name: payee,
      source: 'bank_feed' as const,
      external_id: `sample-review-${i}`,
    })),
  );
  return rows.length + waiting.length;
}

async function ensureAccount(
  store: BooksStore,
  type: Account['type'],
  fields: Partial<Account>,
): Promise<Account> {
  return (
    store.accounts().find((a) => a.type === type) ??
    store.addAccount({
      ...fields,
      type,
      source: 'upload',
      opening_balance_date: `${new Date().getFullYear()}-01-01`,
    })
  );
}

/** Two pretend bank feeds so Settings has something to show in demo mode. */
async function sampleConnections(
  store: BooksStore,
  bank: Account[],
  cards: Account[],
): Promise<void> {
  if (store.connections().length) return;
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const feeds: [string, Account[], Partial<BankConnection>][] = [
    ['First Coast Bank', bank, { status: 'active', last_synced_at: hoursAgo(3) }],
    [
      'Harbor Card Services',
      cards,
      {
        status: 'needs_reauth',
        last_synced_at: hoursAgo(26 * 24),
        last_error: 'The bank asked you to sign in again',
      },
    ],
  ];
  for (const [name, accounts, fields] of feeds) {
    const c = await store.addConnection({ provider: 'teller', institution_name: name, ...fields });
    for (const a of accounts)
      await store.updateAccount(a.id, { bank_connection_id: c.id, source: 'teller' });
  }
}
