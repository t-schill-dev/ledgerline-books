import { APP_CONFIG } from './app-config';
import { clearActive, isIdle, LAST_ACTIVE_KEY, markActive, readLastActive } from './activity';

describe('activity', () => {
  const limit = APP_CONFIG.idleSignOutMinutes * 60_000;

  it('is idle only after the limit', () => {
    expect(isIdle(null, 1e12)).toBe(false);
    expect(isIdle(1e12, 1e12 + limit - 1)).toBe(false);
    expect(isIdle(1e12, 1e12 + limit)).toBe(true);
  });

  it('stores, reads and clears the last activity', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as unknown as Storage;
    expect(readLastActive(storage)).toBeNull();
    markActive(123, storage);
    expect(store.get(LAST_ACTIVE_KEY)).toBe('123');
    expect(readLastActive(storage)).toBe(123);
    clearActive(storage);
    expect(readLastActive(storage)).toBeNull();
  });
});
