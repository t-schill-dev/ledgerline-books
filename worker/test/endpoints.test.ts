import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { authenticate, supabaseVerifier } from '../src/auth';
import { appFor, baseData, BIZ, ENV_ON, fakeClaude, fakeSupabase, USER } from './helpers';

describe('usage and housekeeping', () => {
  const claude = fakeClaude(() => ({ results: [] }));

  it('answers health without signing in', async () => {
    const res = await appFor(ENV_ON, fakeSupabase(baseData()), claude.client)('/health', { token: null });
    expect((await res.json()).ok).toBe(true);
  });

  it('reports spending this month and never calls Claude', async () => {
    const data = baseData();
    data.ai_interactions = [{ model: 'claude-sonnet-5-5', input_tokens: 500_000, output_tokens: 0 }];
    const res = await appFor(ENV_ON, fakeSupabase(data), claude.client)(`/v1/usage?business_id=${BIZ}`);
    expect(await res.json()).toEqual({ available: true, categorize: true, documents: false, bank_feed: false, mcp: false, spent_cents: 100, cap_cents: 500 });
    expect(claude.calls).toHaveLength(0);
  });

  it('says unavailable while the master switch is off', async () => {
    const res = await appFor({ ...ENV_ON, AI_ENABLED: 'false' }, fakeSupabase(baseData()), claude.client)(
      `/v1/usage?business_id=${BIZ}`,
    );
    expect(await res.json()).toEqual({ available: false });
  });

  it('only answers browsers on the allowed list', async () => {
    const app = appFor(ENV_ON, fakeSupabase(baseData()), claude.client);
    const ok = await app('/health', { method: 'OPTIONS', headers: { origin: 'https://books.example.test' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://books.example.test');
    const other = await app('/health', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('returns 404 for unknown paths', async () => {
    expect((await appFor(ENV_ON, fakeSupabase(baseData()), claude.client)('/nope')).status).toBe(404);
  });
});

describe('sign-in token check', () => {
  const secret = 'a-test-secret-that-is-long-enough-for-hs256';
  const env = { ...ENV_ON, SUPABASE_JWT_SECRET: secret };
  const sign = (claims: Record<string, unknown>, exp = '5m') =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://db.example.test/auth/v1')
      .setAudience('authenticated')
      .setSubject(USER)
      .setExpirationTime(exp)
      .sign(new TextEncoder().encode(secret));
  const req = (t: string) => new Request('https://x.test/', { headers: { authorization: `Bearer ${t}` } });

  it('accepts a good token and returns the user', async () => {
    const caller = await authenticate(req(await sign({})), supabaseVerifier(env));
    expect(caller.userId).toBe(USER);
  });
  it('rejects an expired token, a wrong signature and a missing header', async () => {
    const verify = supabaseVerifier(env);
    await expect(authenticate(req(await sign({}, '-1m')), verify)).rejects.toMatchObject({ status: 401 });
    const forged = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(USER)
      .setIssuer('https://db.example.test/auth/v1').setAudience('authenticated').setExpirationTime('5m')
      .sign(new TextEncoder().encode('another-secret-another-secret-another'));
    await expect(authenticate(req(forged), verify)).rejects.toMatchObject({ status: 401 });
    await expect(authenticate(new Request('https://x.test/'), verify)).rejects.toMatchObject({ status: 401 });
  });
});
