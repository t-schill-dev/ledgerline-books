import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { BooksStore } from '../core/books.store';
import { extensionOf, fileNameFor } from '../core/filing';
import { money, shortDate } from '../core/format';
import { Modal } from './modal';
import { Toast } from './toast.service';

/**
 * Links a repayment (the business paying the owner back) to the expenses the owner paid
 * personally. The expenses keep their own category and date; the repayment is a transfer.
 */
@Component({
  selector: 'app-reimburse-dialog',
  imports: [Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal
    title="Link reimbursed expenses"
    [sub]="'Which expenses did this ' + money(-repayment()!.amount) + ' transfer pay you back for?'"
    [wide]="true"
    (closed)="closed.emit()"
  >
    @if (owed().length) {
      <div class="tbl-wrap">
        <table>
          <tbody>
            @for (t of owed(); track t.id) {
              <tr>
                <td>
                  <input
                    type="checkbox"
                    [checked]="picked().has(t.id)"
                    [attr.aria-label]="'Include ' + (t.payee_name || t.description_raw)"
                    (change)="toggle(t.id)"
                  />
                </td>
                <td>{{ shortDate(t.txn_date) }}</td>
                <td>{{ t.payee_name || t.description_raw }}</td>
                <td>{{ t.is_split ? 'Split' : store.categoryName(t.category_id) }}</td>
                <td class="amt num">{{ money(t.amount) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <p class="sub" [class.neg]="!matches()">
        Selected {{ money(total()) }} of {{ money(-repayment()!.amount) }}
        {{
          matches()
            ? '. The amounts match.'
            : '. They do not match, which is fine for a partial repayment.'
        }}
      </p>
    } @else {
      <p class="empty">
        No unreimbursed personal expenses. Mark an expense as "paid personally" first, or import it
        with that option.
      </p>
    }
    <div class="field">
      <span class="lbl-sm">Reimbursement file (optional)</span>
      <span class="sub" style="font-size: 13px">
        The expense report or proof of payment. It is filed under Statements / Reimbursements and
        attached to the repayment and to each linked expense.
      </span>
      <div class="row" style="gap: 8px">
        <label class="btn sm"
          >{{ file() ? 'Change file' : 'Choose a file'
          }}<input type="file" hidden (change)="pickFile($event)"
        /></label>
        @if (file(); as f) {
          <span style="font-size: 13px; word-break: break-all">{{ f.name }}</span>
          <button class="btn ghost sm" type="button" (click)="file.set(null)">Remove</button>
        }
      </div>
    </div>
    <div class="row" style="justify-content: flex-end">
      <button class="btn ghost" type="button" (click)="closed.emit()">Cancel</button>
      <button
        class="btn primary"
        type="button"
        [disabled]="!picked().size || busy()"
        (click)="save()"
      >
        Link {{ picked().size }} expense{{ picked().size === 1 ? '' : 's' }}
      </button>
    </div>
  </app-modal>`,
})
export class ReimburseDialog {
  readonly repaymentId = input.required<string>();
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = signal(false);
  protected readonly file = signal<File | null>(null);
  protected readonly repayment = computed(() =>
    this.store.ledger().find((t) => t.id === this.repaymentId()),
  );
  protected readonly owed = computed(() =>
    [...this.store.owed()].sort((a, b) => a.txn_date.localeCompare(b.txn_date)),
  );
  protected readonly total = computed(() =>
    this.owed()
      .filter((t) => this.picked().has(t.id))
      .reduce((s, t) => s - t.amount, 0),
  );
  protected readonly matches = computed(
    () => Math.abs(this.total() + (this.repayment()?.amount ?? 0)) < 0.005,
  );

  protected toggle(id: string): void {
    this.picked.update((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  }

  protected pickFile(e: Event): void {
    const el = e.target as HTMLInputElement;
    this.file.set(el.files?.[0] ?? null);
    el.value = '';
  }

  /** Saves the reimbursement file on the repayment, then links it to each expense too. */
  private async attachFile(file: File, ids: string[]): Promise<void> {
    const r = this.repayment();
    if (!r) return;
    const { hash, existing } = await this.store.findDuplicate(file);
    let fileId = existing?.id;
    if (!fileId) {
      const vendor = r.payee_name || r.description_raw || 'Reimbursement';
      const saved = await this.store.saveFile(file, {
        file_name: fileNameFor(
          { date: r.txn_date, vendor, amount: r.amount, kind: 'other' },
          extensionOf(file.name),
        ),
        original_name: file.name,
        folder_path: 'Statements/Reimbursements',
        kind: 'other',
        vendor_name: vendor,
        amount: r.amount,
        doc_date: r.txn_date,
        transaction_id: r.id,
        hash,
      });
      fileId = saved.id;
    } else {
      await this.store.linkFile(r.id, fileId);
    }
    for (const id of ids) await this.store.linkFile(id, fileId);
  }

  protected async save(): Promise<void> {
    this.busy.set(true);
    try {
      const ids = [...this.picked()];
      await this.store.linkReimbursement(this.repaymentId(), ids);
      const f = this.file();
      if (f) await this.attachFile(f, ids);
      this.toast.show(f ? 'Linked, with the file attached' : 'Linked');
      this.closed.emit();
    } finally {
      this.busy.set(false);
    }
  }
}
