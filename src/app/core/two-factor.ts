/** Small helpers for two-factor sign-in (authenticator app and recovery codes). */

/** Keeps only the digits of what was typed, so "123 456" works. */
export function totpDigits(input: string): string {
  return input.replace(/\D/g, '');
}

/** A 6-digit authenticator code. */
export function isTotpCode(input: string): boolean {
  return /^\d{6}$/.test(totpDigits(input));
}

/** Recovery codes look like a1b2-c3d4-e5f6-a7b8; case, spaces and dashes don't matter. */
export function recoveryDigits(input: string): string {
  return input.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
}

export function isRecoveryCode(input: string): boolean {
  return recoveryDigits(input).length === 16;
}

/** Puts a recovery code into the a1b2-c3d4-e5f6-a7b8 shape. */
export function formatRecoveryCode(input: string): string {
  return (recoveryDigits(input).match(/.{1,4}/g) ?? []).join('-');
}

/** The key to type by hand, in groups of four so it is easier to read. */
export function spacedSecret(secret: string): string {
  return (secret.replace(/\s+/g, '').match(/.{1,4}/g) ?? []).join(' ');
}

/** The recovery codes as text for a download or print (one per line, with a short note). */
export function recoveryCodesText(codes: string[], appName: string, email: string | null): string {
  const who = email ? ` for ${email}` : '';
  return [
    `${appName} recovery codes${who}`,
    '',
    'Each code works one time. Use one if you lose your authenticator app.',
    'Using a code turns off the authenticator, so you set it up again afterwards.',
    'Keep this somewhere safe, like a password manager.',
    '',
    ...codes,
    '',
  ].join('\n');
}

/** Plain-language message for a failed code check. */
export function friendlyCodeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  if (/invalid totp|invalid.*code|mfa verification failed/i.test(msg))
    return 'That code is not right. Check the 6 digits in your app and try again.';
  if (/rate limit|too many/i.test(msg)) return 'Too many tries. Wait a minute and try again.';
  if (/expired|challenge/i.test(msg))
    return 'That code took too long. Try the new code in your app.';
  return msg || 'Something went wrong. Try again.';
}

/** Saves text as a file in the browser. */
export function downloadText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
