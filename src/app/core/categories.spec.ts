import seed from '../data/categories.generated.json';
import {
  categoryNameProblem,
  categorySource,
  EXPENSE_SUBGROUPS,
  effectiveCategories,
  expenseSubgroup,
  parentChoices,
  sortCategories,
} from './categories';
import { Category, CategoryPreference } from './models';

const rows = seed as unknown as Category[];
const byCode = (list: Category[], code: string) => list.find((c) => c.code === code)!;
const pref = (code: string, p: Partial<CategoryPreference>): CategoryPreference => ({
  id: 'p-' + code,
  business_id: 'b1',
  category_id: byCode(rows, code).id,
  enabled: true,
  name: null,
  default_business_use_pct: null,
  removed: false,
  created_at: '2026-11-08T00:00:00Z',
  ...p,
});

describe('categories', () => {
  it('turns on the recommended set and leaves the catalogue off', () => {
    const list = effectiveCategories(rows, []);
    expect(byCode(list, 'meals').is_active).toBe(true);
    expect(byCode(list, 'online_ads').is_active).toBe(false);
    expect(categorySource(byCode(list, 'meals'))).toBe('recommended');
    expect(categorySource(byCode(list, 'online_ads'))).toBe('catalogue');
  });

  it('applies a business’s choices to system categories', () => {
    const list = effectiveCategories(rows, [
      pref('online_ads', { enabled: true }),
      pref('entertainment', { enabled: false }),
      pref('phone_internet', { name: 'Phone', default_business_use_pct: 80 }),
    ]);
    expect(byCode(list, 'online_ads').is_active).toBe(true);
    expect(byCode(list, 'entertainment').is_active).toBe(false);
    const phone = byCode(list, 'phone_internet');
    expect(phone.name).toBe('Phone');
    expect(phone.default_business_use_pct).toBe(80);
    expect(phone.deductible_pct).toBe(100);
    expect(phone.schedule_c_line).toBe('27a');
  });

  it('keeps the categories the app files into turned on', () => {
    const list = effectiveCategories(rows, [pref('uncategorized', { enabled: false })]);
    expect(byCode(list, 'uncategorized').is_active).toBe(true);
  });

  it('leaves custom categories as they are', () => {
    const custom = { ...byCode(rows, 'supplies'), id: 'c1', code: null, is_system: false };
    custom.is_active = false;
    expect(effectiveCategories([custom], [])[0].is_active).toBe(false);
    expect(categorySource(custom)).toBe('custom');
  });

  it('sorts subcategories right after their parent', () => {
    const list = sortCategories(rows);
    const i = list.findIndex((c) => c.code === 'travel');
    expect(list.slice(i, i + 3).map((c) => c.code)).toEqual(['travel', 'airfare', 'lodging']);
  });

  it('checks names', () => {
    expect(categoryNameProblem('  ', rows, null)).toBe('Enter a name');
    expect(categoryNameProblem('supplies', rows, null)).toContain('already exists');
    expect(categoryNameProblem('Supplies', rows, byCode(rows, 'supplies').id)).toBeNull();
    expect(categoryNameProblem('A/B', rows, null)).toContain('/');
    expect(categoryNameProblem('Drone parts', rows, null)).toBeNull();
  });

  it('offers top-level system categories as parents', () => {
    const p = parentChoices(rows);
    expect(p.some((c) => c.code === 'supplies')).toBe(true);
    expect(p.some((c) => c.code === 'airfare' || c.code === 'uncategorized')).toBe(false);
  });

  it('gives every catalogue subcategory its parent’s kind and tax line', () => {
    for (const c of rows.filter((r) => r.parent_id)) {
      const parent = rows.find((r) => r.id === c.parent_id)!;
      expect(c.kind).toBe(parent.kind);
      expect(c.schedule_c_line).toBe(parent.schedule_c_line);
    }
  });
});

import { categoryGroup } from './categories';
describe('categoryGroup', () => {
  it('puts money-moving categories under Transfer and leaves the rest alone', () => {
    expect(categoryGroup({ kind: 'non_pl', code: 'owner_draw' })).toBe('transfer');
    expect(categoryGroup({ kind: 'non_pl', code: 'transfer' })).toBe('transfer');
    expect(categoryGroup({ kind: 'non_pl', code: 'estimated_tax' })).toBe('non_pl');
    expect(categoryGroup({ kind: 'expense', code: 'transfer' })).toBe('expense');
  });
});

describe('expense subgroups', () => {
  const cat = (id: string, code: string | null, parent_id: string | null = null) =>
    ({ id, code, parent_id }) as never;
  const all = [
    cat('a', 'software'),
    cat('b', 'airfare'),
    cat('c', 'legal'),
    cat('d', 'taxes_licenses'),
    cat('e', 'wages'),
    cat('f', null, 'a'),
  ];

  it('places the common expenses in the subgroups', () => {
    expect(expenseSubgroup(all[0], all)).toBe('office');
    expect(expenseSubgroup(all[1], all)).toBe('travel');
    expect(expenseSubgroup(all[2], all)).toBe('professional');
    expect(expenseSubgroup(all[3], all)).toBe('taxes');
  });

  it('puts anything else in Other', () => {
    expect(expenseSubgroup(all[4], all)).toBe('other');
  });

  it('files a category you added under the one it reports to', () => {
    expect(expenseSubgroup(all[5], all)).toBe('office');
  });

  it('uses the group you picked over the one it reports to', () => {
    expect(expenseSubgroup({ code: null, parent_id: 'a', subgroup: 'taxes' }, all)).toBe('taxes');
  });

  it('lists Taxes and Other last', () => {
    expect(EXPENSE_SUBGROUPS.map((g) => g.id).slice(-2)).toEqual(['taxes', 'other']);
  });
});

describe('removed categories', () => {
  it('leaves a removed system category out of the list', () => {
    const code = rows.find((c) => c.is_system && !c.is_default && c.code)!.code!;
    const list = effectiveCategories(rows, [pref(code, { removed: true, enabled: false })]);
    expect(list.some((c) => c.code === code)).toBe(false);
    expect(list.length).toBe(rows.length - 1);
  });
});
