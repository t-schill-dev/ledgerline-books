/** What the owner has ticked off in "Import your data". Kept in this browser, one record per business. */
export interface GuidedState {
  accountsConfirmed: boolean;
  /** How each account in step 2 will be filled. */
  fill: Record<string, 'feed' | 'csv'>;
  /** How many accounts the owner said will come from a bank feed. */
  feedPlanned: number;
  /** The owner looked at the test-data warning and says the data is real. */
  testDataIgnored: boolean;
  banksStepDone: boolean;
  filesStepDone: boolean;
  checkStepDone: boolean;
  finished: boolean;
}

export const EMPTY_GUIDED: GuidedState = {
  accountsConfirmed: false,
  fill: {},
  feedPlanned: 0,
  testDataIgnored: false,
  banksStepDone: false,
  filesStepDone: false,
  checkStepDone: false,
  finished: false,
};

const key = (businessId: string) => `ll_guided_import_${businessId}`;

export function readGuided(businessId: string | null | undefined): GuidedState {
  if (!businessId) return { ...EMPTY_GUIDED };
  try {
    const raw = localStorage.getItem(key(businessId));
    return raw ? { ...EMPTY_GUIDED, ...(JSON.parse(raw) as Partial<GuidedState>) } : { ...EMPTY_GUIDED };
  } catch {
    return { ...EMPTY_GUIDED };
  }
}

export function writeGuided(businessId: string, s: GuidedState): void {
  try {
    localStorage.setItem(key(businessId), JSON.stringify(s));
  } catch {
    /* private mode: progress just isn't remembered */
  }
}
