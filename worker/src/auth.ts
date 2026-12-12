import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Env } from './env';
import { HttpError } from './errors';

export interface Caller {
  userId: string;
  /** The caller's own token. Database calls use it so row-level security applies. */
  token: string;
}

export type Verifier = (token: string) => Promise<{ sub: string }>;

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Checks a Supabase access token. Projects with signing keys are checked against the
 * project's public key set; projects on the older shared secret use SUPABASE_JWT_SECRET.
 */
export function supabaseVerifier(env: Env): Verifier {
  return async (token) => {
    if (!env.SUPABASE_URL) throw new HttpError(503, 'not_configured', 'The AI service is not set up yet.');
    const issuer = `${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1`;
    const opts = { issuer, audience: 'authenticated' };
    let payload;
    if (env.SUPABASE_JWT_SECRET) {
      ({ payload } = await jwtVerify(token, new TextEncoder().encode(env.SUPABASE_JWT_SECRET), opts));
    } else {
      let set = jwks.get(issuer);
      if (!set) jwks.set(issuer, (set = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`))));
      ({ payload } = await jwtVerify(token, set, opts));
    }
    if (!payload.sub) throw new Error('no subject');
    return { sub: payload.sub };
  };
}

export async function authenticate(request: Request, verify: Verifier): Promise<Caller> {
  const header = request.headers.get('authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'unauthorized', 'Sign in again to use this.');
  try {
    const { sub } = await verify(token);
    return { userId: sub, token };
  } catch {
    throw new HttpError(401, 'unauthorized', 'Your sign-in has expired. Sign in again.');
  }
}
