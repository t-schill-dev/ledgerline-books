import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DraftRow, documentProblem } from '../core/ai';
import { BooksStore } from '../core/books.store';
import { money } from '../core/format';
import { Modal } from './modal';
import { Toast } from './toast.service';

interface Row extends DraftRow {
  keep: boolean;
}

/**
 * Claude reads a receipt, invoice or statement into draft rows. The owner checks and edits each
 * row; the ones kept go to the review queue as waiting transactions. Nothing is filed.
 */
@Component({
  selector: 'app-read-doc-dialog',
  imports: [FormsModule, Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal
    title="Read a receipt or statement"
    sub="Claude reads the document and fills in the details. You check them before anything is added."
    [wide]="true"
    (closed)="closed.emit()"
  >
    @if (!rows().length) {
      <div class="map-grid">
        <div class="field">
          <label for="docFile">Photo or PDF</label>
          <input
            id="docFile"
            type="file"
            accept="image/*,application/pdf"
            (change)="pick($event)"
          />
        </div>
        <div class="field" style="grid-column: 1 / -1">
          <label for="docAcct">Account</label>
          <select id="docAcct" [(ngModel)]="accountId">
            @for (a of store.accounts(); track a.id) {
              <option [ngValue]="a.id">{{ a.name }}</option>
            }
          </select>
        </div>
      </div>
      <p class="sub" style="font-size:12px;margin:0">
        The picture or PDF is sent to Claude to be read. Photos up to 5 MB, PDFs up to 10 MB. A
        receipt costs a few cents; a long statement a little more.
      </p>
    } @else {
      @if (warnings().length) {
        <div class="callout" role="status">
          @for (w of warnings(); track w) {
            <div>{{ w }}</div>
          }
        </div>
      }
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Add</th>
              <th>Date</th>
              <th>Payee</th>
              <th class="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            @for (r of rows(); track $index; let i = $index) {
              <tr>
                <td>
                  <input
                    type="checkbox"
                    [attr.aria-label]="'Add row ' + (i + 1)"
                    [(ngModel)]="r.keep"
                  />
                </td>
                <td>
                  <input
                    type="date"
                    [attr.aria-label]="'Date, row ' + (i + 1)"
                    [(ngModel)]="r.txn_date"
                  />
                </td>
                <td>
                  <input [attr.aria-label]="'Payee, row ' + (i + 1)" [(ngModel)]="r.payee_name" />
                </td>
                <td class="num">
                  <input
                    type="number"
                    step="0.01"
                    [attr.aria-label]="'Amount, row ' + (i + 1)"
                    [(ngModel)]="r.amount"
                  />
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <p class="sub" style="font-size:12px;margin:0">
        Money out is negative. Claude can misread a blurry photo, so check each amount against the
        document. Rows go to the review queue, where you pick the category.
      </p>
    }
    @if (error()) {
      <div class="err" role="alert">{{ error() }}</div>
    }
    <div class="row" style="justify-content:flex-end">
      <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
      @if (!rows().length) {
        <button class="btn primary" type="button" [disabled]="busy() || !file" (click)="read()">
          {{ busy() ? 'Reading…' : 'Read it' }}
        </button>
      } @else {
        <button
          class="btn primary"
          type="button"
          [disabled]="busy() || !keptCount()"
          (click)="add()"
        >
          Add {{ keptCount() }} to the review queue
        </button>
      }
    </div>
  </app-modal>`,
})
export class ReadDocDialog {
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected file: File | null = null;
  protected accountId: string | null = this.store.accounts().find((a) => a.is_active)?.id ?? null;
  protected readonly rows = signal<Row[]>([]);
  protected readonly warnings = signal<string[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private docType = 'receipt';
  private vendor: string | null = null;
  protected readonly keptCount = computed(() => this.rows().filter((r) => r.keep).length);

  protected pick(e: Event): void {
    const f = (e.target as HTMLInputElement).files?.[0] ?? null;
    const problem = f ? documentProblem(f) : null;
    this.error.set(problem ?? '');
    this.file = problem ? null : f;
  }

  protected async read(): Promise<void> {
    if (!this.file) return;
    if (!this.accountId) return this.error.set('Add an account first.');
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.store.readDocument(this.file);
      if (!r.drafts.length) {
        this.error.set('Claude could not find any amounts in this document.');
        return;
      }
      this.docType = r.document.type;
      this.vendor = r.document.vendor || null;
      this.warnings.set(r.warnings);
      this.rows.set(r.drafts.map((d) => ({ ...d, keep: true })));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Claude could not read this document');
    } finally {
      this.busy.set(false);
    }
  }

  protected async add(): Promise<void> {
    const kept = this.rows().filter((r) => r.keep);
    if (kept.some((r) => !r.txn_date || !r.payee_name.trim() || !Number(r.amount)))
      return this.error.set('Each row needs a date, a payee and an amount.');
    this.busy.set(true);
    try {
      await this.store.addFromDocument(
        this.file!,
        this.docType === 'statement' ? 'statement' : 'receipt',
        this.accountId!,
        kept.map((r) => ({
          txn_date: r.txn_date,
          payee_name: r.payee_name.trim(),
          description_raw: r.description_raw || r.payee_name.trim(),
          amount: Math.round(Number(r.amount) * 100) / 100,
        })),
        this.vendor,
      );
      this.toast.show(`Added ${kept.length} to the review queue`);
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not add these');
    } finally {
      this.busy.set(false);
    }
  }
}
