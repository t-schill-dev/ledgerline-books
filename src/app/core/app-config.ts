/**
 * Business rules the app applies that are not tax figures. Tax figures (rates,
 * thresholds, brackets, due dates) live per year in data/taxParameters.json and the
 * tax_parameters table; connection settings come from the build environment.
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
} as const;
