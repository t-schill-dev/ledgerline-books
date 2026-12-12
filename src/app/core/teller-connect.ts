/** What the app needs from a finished Teller Connect sign-in. */
export interface Enrollment {
  accessToken: string;
  enrollmentId: string;
  institution: string;
}

interface ConnectResult {
  accessToken?: unknown;
  enrollment?: { id?: unknown; institution?: { name?: unknown } };
}

/** Reads the object Teller Connect hands back; returns null if anything needed is missing. */
export function parseEnrollment(r: ConnectResult | null | undefined): Enrollment | null {
  const accessToken = typeof r?.accessToken === 'string' ? r.accessToken : '';
  const enrollmentId = typeof r?.enrollment?.id === 'string' ? r.enrollment.id : '';
  if (!accessToken || !/^enr_\w+$/.test(enrollmentId)) return null;
  const name = r?.enrollment?.institution?.name;
  return { accessToken, enrollmentId, institution: typeof name === 'string' ? name : 'Bank' };
}

interface TellerSetup {
  applicationId: string;
  environment: string;
  enrollmentId?: string;
  onSuccess: (r: ConnectResult) => void;
  onExit?: () => void;
  onFailure?: (f: { message?: string }) => void;
}
interface TellerGlobal {
  setup(options: TellerSetup): { open(): void };
}

const SCRIPT = 'https://cdn.teller.io/connect/connect.js';

function load(): Promise<TellerGlobal> {
  const w = window as unknown as { TellerConnect?: TellerGlobal };
  if (w.TellerConnect) return Promise.resolve(w.TellerConnect);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.onload = () =>
      w.TellerConnect ? resolve(w.TellerConnect) : reject(new Error('Teller did not load'));
    s.onerror = () => reject(new Error('Could not load the bank sign-in. Check your connection.'));
    document.head.appendChild(s);
  });
}

/**
 * Opens Teller's own sign-in window. Bank passwords go to Teller and the bank, never to this app.
 * Resolves with the enrollment, or null if the owner closed the window.
 */
export async function openTellerConnect(opts: {
  applicationId: string;
  environment: string;
  enrollmentId?: string | null;
}): Promise<Enrollment | null> {
  const teller = await load();
  return new Promise((resolve, reject) => {
    const connect = teller.setup({
      applicationId: opts.applicationId,
      environment: opts.environment,
      ...(opts.enrollmentId ? { enrollmentId: opts.enrollmentId } : {}),
      onSuccess: (r) => {
        const e = parseEnrollment(r);
        e ? resolve(e) : reject(new Error('The bank sign-in did not finish. Try again.'));
      },
      onExit: () => resolve(null),
      onFailure: (f) => reject(new Error(f.message || 'The bank sign-in did not work.')),
    });
    connect.open();
  });
}
