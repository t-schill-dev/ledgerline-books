import { APP_CONFIG } from './app-config';

/** When the owner last used the app, shared by every tab of this browser. */
export const LAST_ACTIVE_KEY = 'll_last_active';

export function readLastActive(storage: Storage = localStorage): number | null {
  try {
    const v = Number(storage.getItem(LAST_ACTIVE_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function markActive(now = Date.now(), storage: Storage = localStorage): void {
  try {
    storage.setItem(LAST_ACTIVE_KEY, String(now));
  } catch {
    /* private mode: the idle check then only runs while the tab is open */
  }
}

/** True once nothing has happened for the configured number of minutes. */
export function isIdle(lastActive: number | null, now = Date.now()): boolean {
  return lastActive !== null && now - lastActive >= APP_CONFIG.idleSignOutMinutes * 60_000;
}

/** Forgets the last activity, on sign-out. */
export function clearActive(storage: Storage = localStorage): void {
  try {
    storage.removeItem(LAST_ACTIVE_KEY);
  } catch {
    /* nothing stored */
  }
}
