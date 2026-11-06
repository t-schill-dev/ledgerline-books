/**
 * Guest demo: a visitor tries the app with made-up books kept in this tab's
 * sessionStorage. Nothing reaches the database, and closing the tab or "Exit demo"
 * throws it away. The key is outside the ll_ table prefix so clearing the demo
 * tables doesn't end guest mode by accident.
 */
export const GUEST_KEY = 'ledgerline_guest';
const FILES_DB = 'ledgerline-files';

function session(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export function isGuest(): boolean {
  return session()?.getItem(GUEST_KEY) === '1';
}

/** Turns guest mode on; the page must reload so the app picks the browser backend. */
export function startGuest(): void {
  session()?.setItem(GUEST_KEY, '1');
}

/** Deletes the guest's books and files and turns guest mode off. */
export function endGuest(): void {
  const s = session();
  if (s)
    Object.keys(s)
      .filter((k) => k === GUEST_KEY || k.startsWith('ll_'))
      .forEach((k) => s.removeItem(k));
  try {
    indexedDB.deleteDatabase(FILES_DB);
  } catch {
    // No IndexedDB: there are no guest files to delete either.
  }
}
