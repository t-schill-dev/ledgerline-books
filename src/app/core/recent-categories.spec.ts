import { MAX_RECENT_CATEGORIES, pushRecent } from './recent-categories';

describe('recent categories', () => {
  it('puts the newest pick first', () => {
    expect(pushRecent(['a', 'b'], 'c')).toEqual(['c', 'a', 'b']);
  });

  it('moves a repeat pick to the top instead of listing it twice', () => {
    expect(pushRecent(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
  });

  it('keeps only the five newest', () => {
    let list: string[] = [];
    for (const id of ['1', '2', '3', '4', '5', '6', '7']) list = pushRecent(list, id);
    expect(list).toEqual(['7', '6', '5', '4', '3']);
    expect(list.length).toBe(MAX_RECENT_CATEGORIES);
  });
});
