import { BooksStore } from '../core/books.store';
import { loadSampleData } from './sample-data';

/** Gives a new guest a finished setup and a year of sample books. */
export async function setUpGuestBooks(store: BooksStore): Promise<void> {
  if (store.setupDone()) return;
  await store.saveBusinessProfile({
    legal_name: 'Sample Training Co. LLC',
    entity_type: 'smllc',
    tax_form: 'schedule_c',
    accounting_method: 'cash',
    full_name: 'Guest',
    filing_status: 'single',
    state: 'FL',
  });
  await loadSampleData(store);
  await store.completeSetup();
}
