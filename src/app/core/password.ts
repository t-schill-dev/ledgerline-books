import { APP_CONFIG } from './app-config';

/** Problem with a new password and its confirmation, or null when it can be used. */
export function newPasswordProblem(password: string, confirm: string, current = ''): string | null {
  if (password.length < APP_CONFIG.minPasswordLength)
    return `Use at least ${APP_CONFIG.minPasswordLength} characters`;
  if (password !== confirm) return 'The two new passwords don’t match';
  if (current && password === current) return 'Choose a password different from the current one';
  return null;
}
