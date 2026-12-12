import { Backend } from './backend';
import { LocalBackend } from './local-backend';
import { SupabaseBackend } from './supabase-backend';
import {
  formatRecoveryCode,
  friendlyCodeError,
  isRecoveryCode,
  isTotpCode,
  recoveryCodesText,
  spacedSecret,
  totpDigits,
} from './two-factor';

describe('two-factor helpers', () => {
  it('accepts a 6-digit code typed with spaces', () => {
    expect(totpDigits('123 456')).toBe('123456');
    expect(isTotpCode('123 456')).toBe(true);
    expect(isTotpCode('12345')).toBe(false);
    expect(isTotpCode('1234567')).toBe(false);
    expect(isTotpCode('abcdef')).toBe(false);
  });

  it('recognises recovery codes whatever the case or dashes', () => {
    expect(isRecoveryCode('A1B2-C3D4-E5F6-A7B8')).toBe(true);
    expect(isRecoveryCode('a1b2c3d4e5f6a7b8')).toBe(true);
    expect(isRecoveryCode('a1b2 c3d4 e5f6 a7b8')).toBe(true);
    expect(isRecoveryCode('a1b2-c3d4')).toBe(false);
    expect(formatRecoveryCode('A1B2C3D4E5F6A7B8')).toBe('a1b2-c3d4-e5f6-a7b8');
  });

  it('groups the setup key in fours', () => {
    expect(spacedSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
  });

  it('writes the recovery codes file', () => {
    const t = recoveryCodesText(['aaaa-bbbb-cccc-dddd'], 'Ledgerline Books', 'me@example.com');
    expect(t).toContain('for me@example.com');
    expect(t).toContain('aaaa-bbbb-cccc-dddd');
  });

  it('turns auth errors into plain language', () => {
    expect(friendlyCodeError(new Error('Invalid TOTP code entered'))).toMatch(/not right/);
    expect(friendlyCodeError(new Error('request rate limit reached'))).toMatch(/Too many/);
  });
});

describe('demo mode', () => {
  it('has no two-factor sign-in and never asks for a code', async () => {
    const db: Backend = new LocalBackend();
    expect(await db.mfaState()).toEqual({ enrolled: false, needsCode: false, factorId: null });
    await expect(db.mfaEnroll()).rejects.toThrow(/Demo mode/);
    await expect(db.useRecoveryCode('x')).rejects.toThrow(/Demo mode/);
    expect(await db.recoveryCodesLeft()).toBe(0);
  });
});

/** A stand-in for the Supabase client with only what the MFA methods call. */
function fakeClient(opts: {
  session?: boolean;
  aal?: string;
  verified?: { id: string }[];
  unverified?: { id: string }[];
  rpc?: Record<string, unknown>;
}) {
  const calls: string[] = [];
  const client = {
    auth: {
      getSession: async () => ({ data: { session: opts.session === false ? null : {} } }),
      refreshSession: async () => void calls.push('refresh'),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: opts.aal ?? 'aal1', nextLevel: 'aal2' },
          error: null,
        }),
        listFactors: async () => ({
          data: {
            totp: opts.verified ?? [],
            all: [
              ...(opts.verified ?? []).map((f) => ({
                ...f,
                factor_type: 'totp',
                status: 'verified',
              })),
              ...(opts.unverified ?? []).map((f) => ({
                ...f,
                factor_type: 'totp',
                status: 'unverified',
              })),
            ],
          },
          error: null,
        }),
        unenroll: async ({ factorId }: { factorId: string }) => {
          calls.push('unenroll:' + factorId);
          return { error: null };
        },
        enroll: async () => ({
          data: {
            id: 'new',
            totp: {
              secret: 'SECRET',
              uri: 'otpauth://x',
              qr_code: 'data:image/svg+xml;utf-8,<svg/>',
            },
          },
          error: null,
        }),
        challengeAndVerify: async ({ factorId, code }: { factorId: string; code: string }) => {
          calls.push(`verify:${factorId}:${code}`);
          return { error: code === '000000' ? new Error('Invalid TOTP code entered') : null };
        },
      },
    },
    rpc: async (name: string) => {
      calls.push('rpc:' + name);
      return { data: opts.rpc?.[name], error: null };
    },
  };
  return { db: new SupabaseBackend('u', 'k', client as never), calls };
}

describe('SupabaseBackend two-factor', () => {
  it('is not asked for a code when signed out or without an authenticator', async () => {
    expect((await fakeClient({ session: false }).db.mfaState()).needsCode).toBe(false);
    expect(await fakeClient({}).db.mfaState()).toEqual({
      enrolled: false,
      needsCode: false,
      factorId: null,
    });
  });

  it('asks for a code when an authenticator exists and the session has not passed it', async () => {
    const s = await fakeClient({ verified: [{ id: 'f1' }] }).db.mfaState();
    expect(s).toEqual({ enrolled: true, needsCode: true, factorId: 'f1' });
    const ok = await fakeClient({ verified: [{ id: 'f1' }], aal: 'aal2' }).db.mfaState();
    expect(ok.needsCode).toBe(false);
  });

  it('verifies the sign-in code against the set-up authenticator', async () => {
    const { db, calls } = fakeClient({ verified: [{ id: 'f1' }] });
    await db.mfaVerify('123456');
    expect(calls).toContain('verify:f1:123456');
    await expect(db.mfaVerify('000000')).rejects.toThrow(/Invalid TOTP/);
  });

  it('clears a half-finished setup before starting a new one', async () => {
    const { db, calls } = fakeClient({ unverified: [{ id: 'old' }] });
    const e = await db.mfaEnroll();
    expect(calls[0]).toBe('unenroll:old');
    expect(e).toEqual({
      factorId: 'new',
      secret: 'SECRET',
      uri: 'otpauth://x',
      qrImage: 'data:image/svg+xml;utf-8,<svg/>',
    });
  });

  it('turns off the authenticator, clears codes and refreshes the session', async () => {
    const { db, calls } = fakeClient({ verified: [{ id: 'f1' }], aal: 'aal2' });
    await db.mfaDisable('f1');
    expect(calls).toEqual(['unenroll:f1', 'rpc:clear_recovery_codes', 'refresh']);
  });

  it('refreshes the session only when a recovery code was accepted', async () => {
    const good = fakeClient({ rpc: { use_recovery_code: true } });
    expect(await good.db.useRecoveryCode('a1b2-c3d4-e5f6-a7b8')).toBe(true);
    expect(good.calls).toContain('refresh');
    const bad = fakeClient({ rpc: { use_recovery_code: false } });
    expect(await bad.db.useRecoveryCode('nope')).toBe(false);
    expect(bad.calls).not.toContain('refresh');
  });
});
