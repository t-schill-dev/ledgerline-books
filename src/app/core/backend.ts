import { InjectionToken } from '@angular/core';
import { TableName, Tables } from './models';
import { SplitLine } from './splits';

export interface AuthUser {
  id: string;
  email: string | null;
}

/**
 * Storage the app talks to. Two implementations: LocalBackend (demo mode,
 * data stays in this browser) and SupabaseBackend (Postgres with row-level security).
 */
export interface Backend {
  readonly mode: 'demo' | 'supabase';

  currentUser(): Promise<AuthUser | null>;
  signIn(email: string, password: string): Promise<AuthUser>;
  signUp(email: string, password: string): Promise<AuthUser | null>;
  signOut(): Promise<void>;
  /** Checks the current password, then sets a new one for the signed-in user. */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  /** Emails a link that opens redirectTo signed in, to choose a new password. */
  sendPasswordReset(email: string, redirectTo: string): Promise<void>;
  /** Sets a new password for the session a reset link opened. */
  setNewPassword(newPassword: string): Promise<void>;

  select<T extends TableName>(table: T, match?: Partial<Tables[T]>): Promise<Tables[T][]>;
  insert<T extends TableName>(table: T, rows: Partial<Tables[T]>[]): Promise<Tables[T][]>;
  update<T extends TableName>(table: T, id: string, patch: Partial<Tables[T]>): Promise<Tables[T]>;
  remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void>;

  /**
   * Replaces all split lines of a transaction in one step and marks it split (and reviewed).
   * An empty list removes the split. Throws a plain message when the lines do not add up.
   */
  setSplits(transactionId: string, lines: SplitLine[]): Promise<void>;

  uploadFile(path: string, file: Blob): Promise<void>;
  /** A URL the browser can open or download; revoke blob: URLs when done. */
  fileUrl(path: string, downloadName?: string): Promise<string>;
  removeFile(path: string): Promise<void>;
}

export const BACKEND = new InjectionToken<Backend>('Backend');
