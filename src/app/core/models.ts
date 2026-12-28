// Row shapes shared by both backends. Names match the Postgres columns in
// supabase/migrations so the same objects work in demo and Supabase mode.

export type Id = string;
export type FilingStatus = 'single' | 'mfj' | 'mfs' | 'hoh';
export type CategoryKind = 'income' | 'cogs' | 'expense' | 'non_pl';

export interface Profile {
  id: Id;
  full_name: string;
  filing_status: FilingStatus;
  state: string | null;
  state_tax_rate: number;
  other_income_estimate: number;
}

export interface Business {
  id: Id;
  owner_id: Id;
  legal_name: string;
  entity_type: 'sole_prop' | 'smllc' | 'multi_llc' | 's_corp' | 'c_corp';
  tax_form: 'schedule_c' | '1065' | '1120s' | '1120';
  accounting_method: 'cash' | 'accrual';
  books_closed_through: string | null;
  setup_completed_at: string | null;
  created_at: string;
}

/** One time the books were closed through a month end; reopening fills the last two fields. */
export interface PeriodClose {
  id: Id;
  business_id: Id;
  period_end: string;
  closed_by: Id | null;
  closed_at: string;
  reopened_at: string | null;
  reopen_reason: string | null;
}

export type AccountType =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'loan'
  | 'cash'
  | 'payment_processor'
  | 'asset'
  | 'equity';
export type AccountSource = 'teller' | 'plaid' | 'simplefin' | 'upload' | 'manual';

export interface Account {
  id: Id;
  business_id: Id;
  name: string;
  type: AccountType;
  institution_name: string | null;
  mask_last4: string | null;
  opening_balance: number;
  opening_balance_date: string | null;
  source: AccountSource;
  bank_connection_id: Id | null;
  last_reconciled_date: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Category {
  id: Id;
  business_id: Id | null;
  parent_id: Id | null;
  code: string | null;
  name: string;
  kind: CategoryKind;
  schedule_c_line: string | null;
  form_1120s_line: string | null;
  deductible_pct: number;
  default_business_use_pct: number;
  is_system: boolean;
  is_active: boolean;
  /** System categories only: part of the recommended set that starts turned on. */
  is_default: boolean;
  sort_order: number | null;
  notes: string | null;
  /** Own categories only: the expense group it is listed under; null follows its parent. */
  subgroup?: 'office' | 'travel' | 'professional' | 'taxes' | 'other' | null;
}

/** A business's own settings for a shared system category. */
export interface CategoryPreference {
  id: Id;
  business_id: Id;
  category_id: Id;
  enabled: boolean;
  /** Display name instead of the standard one; null keeps the standard name. */
  name: string | null;
  default_business_use_pct: number | null;
  /** Taken out of this business's list (still restorable). */
  removed: boolean;
  created_at: string;
}

/** Money a client has agreed to pay but has not paid yet. Not income until it arrives. */
export interface ExpectedIncome {
  id: Id;
  business_id: Id;
  payer: string;
  description: string | null;
  amount: number;
  expected_date: string | null;
  status: 'pending' | 'received';
  notes: string | null;
  created_at: string;
}

/** Equipment that is depreciated over several years instead of deducted at once. */
export interface FixedAsset {
  id: Id;
  business_id: Id;
  name: string;
  date_acquired: string;
  cost: number;
  placed_in_service: string;
  /** Value on the day it went into business use, for something bought personally earlier. */
  fmv_at_service: number | null;
  business_use_pct: number;
  method: 'macrs5' | 'section179';
  notes: string | null;
  created_at: string;
}

export type HomeLine = 'rent' | 'utilities' | 'other';

/** One month of expected home costs, and whether the home office was in use that month. */
export interface HomeOfficeMonth {
  in_business: boolean;
  est_rent: number;
  est_utilities: number;
  est_other: number;
}

/** Home office settings and expected costs for one tax year. */
export interface HomeOfficePlan {
  id: Id;
  business_id: Id;
  year: number;
  method: 'actual' | 'simplified';
  office_sqft: number;
  home_sqft: number;
  months: HomeOfficeMonth[];
  created_at: string;
}

export type ReviewStatus = 'needs_review' | 'reviewed';
export type SuggestionSource = 'rule' | 'past_match' | 'ai';

export interface Transaction {
  id: Id;
  business_id: Id;
  account_id: Id;
  txn_date: string;
  amount: number;
  description_raw: string | null;
  payee_name: string | null;
  category_id: Id | null;
  business_use_pct: number;
  memo: string | null;
  /** Pending until the owner approves (connector rows); posted until a reconciliation clears it. */
  status: 'pending' | 'posted' | 'reconciled';
  review_status: ReviewStatus;
  source: 'bank_feed' | 'upload' | 'manual' | 'mcp';
  external_id: string | null;
  import_batch_id: Id | null;
  suggested_category_id: Id | null;
  suggestion_source: SuggestionSource | null;
  ai_reason: string | null;
  /** Claude's suggested category, shown beside the rule suggestion; never filed on its own. */
  ai_category_id: Id | null;
  ai_confidence: number | null;
  rule_id: Id | null;
  reconciliation_id?: Id | null;
  /** True when the amount is divided across lines in transaction_splits. */
  is_split: boolean;
  deleted_at: string | null;
  /** Hidden from lists, totals and reports but kept; can be restored. */
  excluded_at?: string | null;
  /** Marked by the owner as a regular charge or deposit; listed on the Recurring tab. */
  is_recurring?: boolean;
  /** Paid from a personal account or card, so the business owes it back until reimbursed. */
  owner_paid?: boolean;
  /** Estimated tax payments only: federal (default) or state. State payments are kept out of the federal safe harbor. */
  tax_payment_kind?: 'federal' | 'state';
  /** A home bill counted by the home office worksheet instead of its own category (so never deducted twice). */
  home_expense_kind?: 'rent' | 'utilities' | 'other' | null;
  /** The fixed asset this purchase is, depreciated instead of deducted as an expense. */
  fixed_asset_id?: Id | null;
  /** The repayment transaction (an Owner draw) that paid this one back; null while still owed. */
  reimbursed_by?: Id | null;
  created_at: string;
}

/** One statement matched against an account. Only the latest can be undone. */
export interface Reconciliation {
  id: Id;
  business_id: Id;
  account_id: Id;
  statement_date: string;
  statement_ending_balance: number;
  cleared_count: number;
  created_by: Id | null;
  created_at: string;
  undone_at: string | null;
}

/** One line of a split transaction. Lines add up to the transaction's amount, to the cent. */
export interface TransactionSplit {
  id: Id;
  transaction_id: Id;
  category_id: Id;
  amount: number;
  business_use_pct: number;
  memo: string | null;
}

export interface CategorizationRule {
  id: Id;
  business_id: Id;
  priority: number;
  match_field: 'description' | 'payee' | 'amount' | 'account';
  match_operator: 'contains' | 'equals' | 'starts_with' | 'regex' | 'between';
  match_value: string;
  account_id: Id | null;
  set_category_id: Id;
  set_business_use_pct: number | null;
  auto_accept: boolean;
  created_by: 'user' | 'ai_suggested';
  times_applied: number;
  created_at: string;
}

export interface FileRecord {
  id: Id;
  business_id: Id;
  storage_path: string;
  file_name: string;
  original_name: string | null;
  folder_path: string;
  status: 'reading' | 'needs_check' | 'ready' | 'filed';
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string | null;
  kind: 'receipt' | 'statement' | 'invoice' | 'w9' | 'tax_form' | 'contract' | 'other';
  category_id: Id | null;
  vendor_name: string | null;
  amount: number | null;
  doc_date: string | null;
  filed_by: 'user' | 'ai_confirmed' | null;
  filed_at: string | null;
  retain_until: string | null;
  uploaded_at: string;
  /** Set when the stored copy was removed after a download; the record stays. */
  archived_at?: string | null;
}

export interface TransactionFile {
  transaction_id: Id;
  file_id: Id;
  match_method: 'manual' | 'ai' | 'email_forward';
}

export interface ImportBatch {
  id: Id;
  business_id: Id;
  account_id: Id;
  file_id: Id | null;
  format: 'csv' | 'ofx' | 'qfx' | 'pdf' | 'api_sync';
  column_map: Record<string, unknown> | null;
  rows_total: number | null;
  rows_imported: number | null;
  rows_duplicate: number | null;
  status: 'processing' | 'needs_review' | 'complete' | 'rolled_back';
  created_at: string;
}

export interface BankConnection {
  id: Id;
  business_id: Id;
  provider: 'teller' | 'plaid' | 'simplefin';
  provider_enrollment_id: string | null;
  institution_name: string | null;
  status: 'active' | 'needs_reauth' | 'disconnected' | 'error';
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

/** Whether Claude may help this business, and the most it may spend per month. */
export interface AiSettings {
  id: Id;
  business_id: Id;
  ai_enabled: boolean;
  monthly_cap_cents: number;
  updated_at: string;
}

/** A claude.ai connection the owner approved. The token itself is never shown or stored. */
export interface McpToken {
  id: Id;
  business_id: Id;
  scope: 'read' | 'read_write';
  client_name: string | null;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** One run of the database backup job (written by the job, read-only in the app). */
export interface Backup {
  id: Id;
  started_at: string;
  finished_at: string | null;
  kind: 'weekly' | 'monthly' | 'manual';
  file_name: string | null;
  size_bytes: number | null;
  destination: string | null;
  status: 'success' | 'failed';
  retain_until: string | null;
  restore_tested_at: string | null;
}

/** An error the app reported from the browser (no personal data; see error-report.ts). */
export interface ClientError {
  id: Id;
  business_id: Id;
  user_id: Id;
  source: 'window_error' | 'unhandled_rejection' | 'angular';
  message: string;
  stack: string | null;
  route: string | null;
  user_agent: string | null;
  fingerprint: string;
  created_at: string;
}

export interface EstimatedPayment {
  id: Id;
  business_id: Id;
  tax_year: number;
  quarter: number;
  jurisdiction: 'federal' | 'state';
  paid_date: string | null;
  amount: number | null;
  transaction_id: Id | null;
}

export interface MileageLog {
  id: Id;
  business_id: Id;
  trip_date: string;
  vehicle: string | null;
  purpose: string;
  from_location: string | null;
  to_location: string | null;
  miles: number;
  rate_per_mile: number;
}

/** One tax figure for a year (rates, thresholds, brackets, due dates). */
export interface TaxParameter {
  tax_year: number;
  code: string;
  filing_status: string;
  value: number | null;
  value_text: string | null;
}

export type MemberRole = 'owner' | 'assistant';

/** Someone with access to a business: the owner, or an assistant with their own login. */
export interface BusinessMember {
  id: Id;
  business_id: Id;
  user_id: Id;
  role: MemberRole;
  email: string | null;
  invited_by: Id | null;
  created_at: string;
}

/** An invitation waiting for the person to sign in with this email and accept. */
export interface BusinessInvite {
  id: Id;
  business_id: Id;
  email: string;
  role: 'assistant';
  invited_by: Id | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
}

/** An invitation as the invited person sees it. */
export interface PendingInvite {
  id: Id;
  business_name: string;
  role: string;
  invited_at: string;
  expires_at: string;
}

/** Tables the app reads and writes through a backend. */
export interface Tables {
  profiles: Profile;
  businesses: Business;
  business_members: BusinessMember;
  business_invites: BusinessInvite;
  accounts: Account;
  categories: Category;
  category_preferences: CategoryPreference;
  home_office_plans: HomeOfficePlan;
  fixed_assets: FixedAsset;
  expected_income: ExpectedIncome;
  transactions: Transaction;
  reconciliations: Reconciliation;
  transaction_splits: TransactionSplit;
  categorization_rules: CategorizationRule;
  files: FileRecord;
  transaction_files: TransactionFile;
  import_batches: ImportBatch;
  bank_connections: BankConnection;
  estimated_payments: EstimatedPayment;
  mileage_logs: MileageLog;
  backups: Backup;
  ai_settings: AiSettings;
  mcp_tokens: McpToken;
  client_errors: ClientError;
  period_closes: PeriodClose;
  tax_parameters: TaxParameter;
}
export type TableName = keyof Tables;
