import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { BooksStore } from '../core/books.store';
import { money, shortDate } from '../core/format';
import { Guide, Outcome, planGuide, Planned, readGuide } from '../core/reimbursement-import';
import { Modal } from './modal';
import { Toast } from './toast.service';

const LABEL: Record<Outcome, string> = {
  link: 'Will link to the repayment',
  owed: 'Still owed, stays in Not reimbursed',
  no_repayment: 'Repayment row not found. Marked paid personally, not linked',
  no_expense: 'No matching charge in your books',
  ambiguous: 'More than one charge fits. Skipped',
};

/**
 * Import a file that says which personally paid charges were repaid, and by which transfer.
 * It marks the charges as paid personally and links each to its repayment row, so nothing
 * has to be edited by hand.
 */
@Component({
  selector: 'app-reimbursement-import-dialog',
  imports: [Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal
    title="Import reimbursement links"
    sub="A CSV with one row per personally paid charge: charge date, vendor, card, charge amount, amount repaid, repayment date, repayment transfer and status."
    [wide]="true"
    (closed)="closed.emit()"
  >
    <div class="row" style="gap: 8px">
      <label class="btn sm"
        >{{ fileName() ? 'Choose another file' : 'Choose a CSV file'
        }}<input type="file" accept=".csv,text/csv" hidden (change)="read($event)"
      /></label>
      @if (fileName()) {
        <span style="font-size: 13px">{{ fileName() }}</span>
      }
    </div>
    @if (error()) {
      <p class="sub neg" role="alert">{{ error() }}</p>
    }
    @if (plan().length) {
      <p class="sub" role="status">
        {{ count('link') }} to link, {{ count('owed') + count('no_repayment') }} marked paid
        personally only, {{ count('no_expense') + count('ambiguous') }} skipped.
      </p>
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Charge</th>
              <th scope="col">Vendor</th>
              <th scope="col" class="amt">Amount</th>
              <th scope="col">What happens</th>
            </tr>
          </thead>
          <tbody>
            @for (p of plan(); track p.row.line) {
              <tr>
                <td>{{ shortDate(p.row.date) }}</td>
                <td>{{ p.row.vendor }}</td>
                <td class="amt num">{{ money(p.row.cents / 100) }}</td>
                <td>
                  <span
                    class="pill"
                    [class.ok]="p.outcome === 'link'"
                    [class.info]="p.outcome === 'owed'"
                    [class.warn]="p.outcome !== 'link' && p.outcome !== 'owed'"
                    >{{ label[p.outcome] }}</span
                  >
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
    <div class="row" style="justify-content: flex-end">
      <button class="btn ghost" type="button" (click)="closed.emit()">Cancel</button>
      <button class="btn primary" type="button" [disabled]="!applicable() || busy()" (click)="apply()">
        Apply {{ applicable() }} change{{ applicable() === 1 ? '' : 's' }}
      </button>
    </div>
  </app-modal>`,
})
export class ReimbursementImportDialog {
  readonly closed = output<void>();
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
  protected readonly label = LABEL;
  protected readonly fileName = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  private readonly guide = signal<Guide | null>(null);

  protected readonly plan = computed<Planned[]>(() => {
    const g = this.guide();
    return g ? planGuide(g, this.store.ledger(), this.store.accounts()) : [];
  });
  protected readonly applicable = computed(
    () => this.plan().filter((p) => p.expenseId).length,
  );
  protected count(o: Outcome): number {
    return this.plan().filter((p) => p.outcome === o).length;
  }

  protected async read(e: Event): Promise<void> {
    const el = e.target as HTMLInputElement;
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    this.fileName.set(file.name);
    const g = readGuide(await file.text());
    this.guide.set(g.rows.length ? g : null);
    this.error.set(
      g.errors.length && !g.rows.length
        ? g.errors[0].why
        : g.errors.length
          ? `${g.errors.length} row(s) could not be read and are left out.`
          : '',
    );
  }

  protected async apply(): Promise<void> {
    this.busy.set(true);
    let failed = 0;
    try {
      const byRepayment = new Map<string, string[]>();
      const only: string[] = [];
      for (const p of this.plan()) {
        if (!p.expenseId) continue;
        if (p.outcome === 'link' && p.repaymentId) {
          byRepayment.set(p.repaymentId, [...(byRepayment.get(p.repaymentId) ?? []), p.expenseId]);
        } else only.push(p.expenseId);
      }
      for (const [rep, ids] of byRepayment) {
        try {
          await this.store.linkReimbursement(rep, ids);
        } catch {
          failed += ids.length; // a closed month blocks it
        }
      }
      if (only.length) {
        try {
          await this.store.setOwnerPaid(only, true);
        } catch {
          failed += only.length;
        }
      }
      this.toast.show(
        failed ? `Done, but ${failed} could not change (a closed month blocks it)` : 'Reimbursements updated',
      );
      this.closed.emit();
    } finally {
      this.busy.set(false);
    }
  }
}
