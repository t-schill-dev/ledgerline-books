/** What the app needs from a finished Plaid Link sign-in. */
export interface Enrollment {
  publicToken: string;
  institution: string;
}

interface LinkMetadata {
  institution?: { name?: unknown } | null;
}

/** Reads what Plaid Link hands back; returns null if anything needed is missing. */
export function parseEnrollment(
  publicToken: unknown,
  metadata: LinkMetadata | null | undefined,
): Enrollment | null {
  if (typeof publicToken !== 'string' || !/^public-[\w-]{8,200}$/.test(publicToken)) return null;
  const name = metadata?.institution?.name;
  return {
    publicToken,
    institution: typeof name === 'string' && name.trim() ? name.trim() : 'Bank',
  };
}

interface PlaidHandler {
  open(): void;
  destroy?(): void;
}
interface PlaidGlobal {
  create(options: {
    token: string;
    /** The address the bank sent the owner back to, when returning from an OAuth bank. */
    receivedRedirectUri?: string;
    onSuccess: (publicToken: string, metadata: LinkMetadata) => void;
    onExit?: (error: { display_message?: string; error_message?: string } | null) => void;
  }): PlaidHandler;
}

const SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';

function load(): Promise<PlaidGlobal> {
  const w = window as unknown as { Plaid?: PlaidGlobal };
  if (w.Plaid) return Promise.resolve(w.Plaid);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.onload = () =>
      w.Plaid ? resolve(w.Plaid) : reject(new Error('The bank sign-in did not load. Try again.'));
    s.onerror = () => reject(new Error('Could not load the bank sign-in. Check your connection.'));
    document.head.appendChild(s);
  });
}

/**
 * Opens Plaid's own sign-in window with a one-time link token from the worker. Bank passwords go
 * to Plaid and the bank, never to this app. Resolves with the result, or null if the owner closed
 * the window. In "update mode" (signing in again) there is no new public token, so it resolves
 * with an empty token.
 */
export async function openPlaidLink(
  linkToken: string,
  update = false,
  receivedRedirectUri?: string,
): Promise<Enrollment | null> {
  const plaid = await load();
  return new Promise((resolve, reject) => {
    const handler = plaid.create({
      token: linkToken,
      ...(receivedRedirectUri ? { receivedRedirectUri } : {}),
      onSuccess: (publicToken, metadata) => {
        if (update) return resolve({ publicToken: '', institution: 'Bank' });
        const e = parseEnrollment(publicToken, metadata);
        e ? resolve(e) : reject(new Error('The bank sign-in did not finish. Try again.'));
      },
      onExit: (err) =>
        err
          ? reject(
              new Error(
                err.display_message || err.error_message || 'The bank sign-in did not work.',
              ),
            )
          : resolve(null),
    });
    handler.open();
  });
}
