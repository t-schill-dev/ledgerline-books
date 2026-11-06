import { Tables } from './models';

/** Everything one business owns, as plain rows. File contents are not included. */
export interface Snapshot {
  format: 'ledgerline-backup';
  version: 1;
  exported_at: string;
  business_id: string | null;
  tables: Partial<{ [K in keyof Tables]: Tables[K][] }>;
}

export function buildSnapshot(
  tables: Snapshot['tables'],
  businessId: string | null,
  now = new Date(),
): Snapshot {
  return {
    format: 'ledgerline-backup',
    version: 1,
    exported_at: now.toISOString(),
    business_id: businessId,
    // System categories ship with the app; only the owner's own ones are worth keeping.
    tables: { ...tables, categories: (tables.categories ?? []).filter((c) => !c.is_system) },
  };
}

/** Row counts per table, for the summary line next to the download button. */
export function snapshotCounts(s: Snapshot): Record<string, number> {
  return Object.fromEntries(Object.entries(s.tables).map(([k, v]) => [k, v?.length ?? 0]));
}

export function backupFileName(businessName: string, now = new Date()): string {
  const slug = businessName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Ledgerline';
  return `${slug}-backup-${now.toISOString().slice(0, 10)}.json`;
}

export function downloadJson(fileName: string, data: unknown): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
