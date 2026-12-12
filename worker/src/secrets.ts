/**
 * Encrypts small secrets (bank access tokens) with AES-256-GCM before they are stored.
 * The key lives only in Cloudflare (TELLER_TOKEN_KEY). The connection id is bound in as
 * additional data, so a stored token cannot be moved to a different connection.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function importKey(keyB64: string | undefined): Promise<CryptoKey> {
  const raw = keyB64 ? unb64(keyB64) : new Uint8Array();
  if (raw.length !== 32) throw new Error('TELLER_TOKEN_KEY must be 32 bytes, base64 encoded');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(
  keyB64: string | undefined,
  plain: string,
  context: string,
): Promise<string> {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(context) },
    key,
    enc.encode(plain),
  );
  return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function decryptSecret(
  keyB64: string | undefined,
  stored: string,
  context: string,
): Promise<string> {
  const [v, iv, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('Unknown secret format');
  const key = await importKey(keyB64);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(context) },
    key,
    unb64(ct),
  );
  return dec.decode(plain);
}
