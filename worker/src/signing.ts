/** Small signed tokens (HMAC-SHA256) for sign-in requests and one-time codes. */
const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(s: string): Uint8Array {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}

async function key(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/** payload.signature, with an expiry (unix seconds) and a purpose so tokens cannot be swapped. */
export async function signToken(
  secret: string,
  purpose: string,
  payload: Record<string, unknown>,
  expiresAt: number,
): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, purpose, exp: expiresAt })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret, 'sign'), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function verifyToken<T extends Record<string, unknown>>(
  secret: string,
  purpose: string,
  token: string,
  nowSeconds: number,
): Promise<T | null> {
  const [body, sig] = token.split('.');
  if (!body || !sig || secret.length < 16) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await key(secret, 'verify'), unb64url(sig), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(unb64url(body)));
    if (data.purpose !== purpose || typeof data.exp !== 'number' || data.exp < nowSeconds) return null;
    return data as T;
  } catch {
    return null;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}
