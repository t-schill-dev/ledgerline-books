import { searchCategories } from './category-search';

const items = [
  { id: '1', name: 'Office supplies', group: 'Expenses: Office', line: '18' },
  { id: '2', name: 'Software & subscriptions', group: 'Expenses: Office', line: '18' },
  { id: '3', name: 'Meals', group: 'Expenses: Other', line: '24b' },
  { id: '4', name: 'Sales', group: 'Income', line: '1' },
  { id: '5', name: 'Café supplies', group: 'Expenses: Other', line: null },
];

describe('searchCategories', () => {
  it('returns everything for empty text', () => {
    expect(searchCategories(items, '  ').length).toBe(5);
  });
  it('matches names, ignoring case and accents', () => {
    expect(searchCategories(items, 'CAFE').map((c) => c.id)).toEqual(['5']);
  });
  it('puts names that start with the text first', () => {
    expect(searchCategories(items, 'sup').map((c) => c.id)).toEqual(['1', '5']);
  });
  it('requires every word and also looks at the group and line', () => {
    expect(searchCategories(items, 'office soft').map((c) => c.id)).toEqual(['2']);
    expect(searchCategories(items, 'line 24b').map((c) => c.id)).toEqual(['3']);
  });
  it('finds nothing when no word matches', () => {
    expect(searchCategories(items, 'zzz')).toEqual([]);
  });
});
