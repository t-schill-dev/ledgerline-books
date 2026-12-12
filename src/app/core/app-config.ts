/**
 * Business rules the app applies that are not tax figures. Tax figures (rates,
 * thresholds, brackets, due dates) live per year in the tax_parameters table
 * (supabase/migrations); connection settings come from the build environment.
 */
export const APP_CONFIG = {
  /** Receipts and statements are kept this many years from the document date. */
  recordRetentionYears: 7,
  /** A file matches a transaction with the same amount within this many days. */
  receiptMatchDays: 3,
  /** Categories whose payments count toward the 1099-NEC threshold. */
  nec1099CategoryCodes: ['contract_labor', 'legal', 'commissions'],
  /** Settings warns when the newest automatic backup is older than this. */
  backupStaleDays: 8,
  /** Upper bound accepted for the state income tax rate, in percent. */
  maxStateTaxRatePct: 15,
  /** How long a download link to a stored file stays valid, in seconds. */
  signedUrlSeconds: 300,
  /** Categories the app files into itself, so they can't be turned off. */
  requiredCategoryCodes: [
    'revenue',
    'uncategorized',
    'transfer',
    'owner_contribution',
    'owner_draw',
    'estimated_tax',
  ],
  /** Shortest password accepted when signing up or changing it. */
  minPasswordLength: 8,
  /** Signed-in sessions end after this many minutes without activity. */
  idleSignOutMinutes: 30,
  /** Error reporting: the same error is sent at most once per this many minutes. */
  errorDedupeMinutes: 10,
  /** Error reporting: at most this many reports per minute, and per page load. */
  errorsPerMinute: 5,
  errorsPerSession: 30,
  /** Settings shows this many of the newest reported errors. */
  recentErrorsShown: 15,
  /** Longest category name accepted. */
  maxCategoryNameLength: 80,
} as const;
