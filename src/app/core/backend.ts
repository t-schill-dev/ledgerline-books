import { InjectionToken } from '@angular/core';
import { PendingInvite, TableName, Tables } from './models';
import { SplitLine } from './splits';

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Where a login stands with two-factor sign-in. */
export interface MfaState {
  /** An authenticator app is set up for this login. */
  enrolled: boolean;
  /** Signed in with the password, but the 6-digit code has not been entered yet. */
  needsCode: boolean;
  /** The id of the set-up authenticator, if any. */
  factorId: string | null;
}

/** What the person needs to add an authenticator app: scan the picture or type the key. */
export interface MfaEnrollment {
  factorId: string;
  /** The key to type in by hand. */
  secret: string;
  /** otpauth:// link that the QR picture holds. */
  uri: string;
  /** The QR picture, as an image URL (from the setup response, nothing is sent elsewhere). */
  qrImage: string;
}

/**
 * Storage the app talks to. Two implementations: LocalBackend (demo mode,
 * data stays in this browser) and SupabaseBackend (Postgres with row-level security).
 */
export interface Backend {
  readonly mode: 'demo' | 'supabase';

  currentUser(): Promise<AuthUser | null>;
  signIn(email: string, password: string): Promise<AuthUser>;
  signOut(): Promise<void>;
  /** The signed-in user's access token for the AI worker; null in demo mode. */
  accessToken(): Promise<string | null>;
  /** Checks the current password, then sets a new one for the signed-in user. */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  /** Emails a link that opens redirectTo signed in, to choose a new password. */
  sendPasswordReset(email: string, redirectTo: string): Promise<void>;
  /** Sets a new password for the session a reset link opened. */
  setNewPassword(newPassword: string): Promise<void>;

  /** Invitations waiting for the signed-in person's confirmed email address. */
  pendingInvites(): Promise<PendingInvite[]>;
  /** Joins the business the invitation is for. Returns that business's id. */
  acceptInvite(inviteId: string): Promise<string>;
  /** Two-factor state of the current session. Demo mode has none. */
  mfaState(): Promise<MfaState>;
  /** Starts adding an authenticator app. Not final until mfaConfirmEnroll succeeds. */
  mfaEnroll(): Promise<MfaEnrollment>;
  /** Finishes adding the authenticator with a code it shows. The session becomes code-checked. */
  mfaConfirmEnroll(factorId: string, code: string): Promise<void>;
  /** Sign-in step: checks the 6-digit code for a login that has an authenticator. */
  mfaVerify(code: string): Promise<void>;
  /** Turns the authenticator off (needs a code-checked session) and deletes the recovery codes. */
  mfaDisable(factorId: string): Promise<void>;
  /** Throws away a half-finished setup. */
  mfaCancelEnroll(factorId: string): Promise<void>;
  /** Makes 8 new recovery codes, replacing the old ones. Shown once; only hashes are kept. */
  newRecoveryCodes(): Promise<string[]>;
  /** How many unused recovery codes are left. */
  recoveryCodesLeft(): Promise<number>;
  /**
   * Spends a recovery code. A right code turns the authenticator off for this login so the
   * password alone works again. Returns false for a wrong or used code.
   */
  useRecoveryCode(code: string): Promise<boolean>;

  select<T extends TableName>(table: T, match?: Partial<Tables[T]>): Promise<Tables[T][]>;
  insert<T extends TableName>(table: T, rows: Partial<Tables[T]>[]): Promise<Tables[T][]>;
  update<T extends TableName>(table: T, id: string, patch: Partial<Tables[T]>): Promise<Tables[T]>;
  remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void>;

  /**
   * Marks the ticked transactions reconciled and stores the record. Refuses unless the
   * statement balance matches to the cent.
   */
  reconcileAccount(
    accountId: string,
    statementDate: string,
    endingBalance: number,
    transactionIds: string[],
  ): Promise<void>;
  /** Undoes the latest reconciliation of an account. */
  undoReconciliation(reconciliationId: string): Promise<void>;

  /**
   * Replaces all split lines of a transaction in one step and marks it split (and reviewed).
   * An empty list removes the split. Throws a plain message when the lines do not add up.
   */
  setSplits(transactionId: string, lines: SplitLine[]): Promise<void>;

  /**
   * Closes the books through a month end (one month at a time, after review).
   * Throws a plain-language message when the rules are not met.
   */
  closePeriod(businessId: string, through: string): Promise<void>;
  /** Reopens the latest closed month. A reason is required and is kept on record. */
  reopenPeriod(businessId: string, reason: string): Promise<void>;

  /** Erases a transaction that was already deleted (not reconciled, month not closed). Owner only. */
  deleteTransactionForever(id: string): Promise<void>;

  /**
   * Erases the business's money data and accounts (owner only, books must be open).
   * Keeps the business, team, sign-in, categories, backups and audit log.
   */
  resetBusinessData(businessId: string, confirmation: string): Promise<void>;

  /**
   * Owner only: deletes one of the business's own categories. If anything uses it, everything moves
   * to moveTo first (same kind). Refused for transactions in a closed month.
   */
  deleteCategory(id: string, moveTo: string | null): Promise<void>;

  /**
   * Owner only: takes a catalogue or recommended category out of this business's list, moving
   * anything that uses it to moveTo first. The shared row stays; the choice can be undone.
   */
  removeCategory(businessId: string, id: string, moveTo: string | null): Promise<void>;

  /**
   * Owner only: merges a CSV or manual account into a bank-feed account. The bank feed wins on
   * matching transactions; everything else moves over. Refused for reconciled or closed activity.
   */
  mergeAccounts(
    fromId: string,
    intoId: string,
  ): Promise<{ moved: number; duplicates_removed: number }>;

  /**
   * Owner only: deletes an account. "keep" moves its transactions to the "No account (to sort)"
   * account, "delete" erases them. Refused for reconciled activity or closed months.
   */
  deleteAccount(accountId: string, transactions: 'keep' | 'delete'): Promise<{ transactions: number }>;

  uploadFile(path: string, file: Blob): Promise<void>;
  /** A URL the browser can open or download; revoke blob: URLs when done. */
  fileUrl(path: string, downloadName?: string): Promise<string>;
  removeFile(path: string): Promise<void>;
}

export const BACKEND = new InjectionToken<Backend>('Backend');
