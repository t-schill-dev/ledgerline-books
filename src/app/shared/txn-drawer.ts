import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { extensionOf, fileNameFor, folderForCategory } from '../core/filing';
import { BooksStore } from '../core/books.store';
import { categoryGroup } from '../core/categories';
import { longDate, money } from '../core/format';
import { Transaction } from '../core/models';
import { CategorySelect } from './category-select';
import { SplitsEditor } from './splits-editor';
import { RuleDialog } from './rule-dialog';
import { Toast } from './toast.service';

/** Side panel with one transaction's details; changes save as you make them. */
@Component({
  selector: 'app-txn-drawer',
  imports: [FormsModule, RouterLink, CategorySelect, RuleDialog, SplitsEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closeIfTop()' },
  template: `@if (txn(); as t) {
    <div class="drawer-bg" (click)="closed.emit()"></div>
    <aside class="drawer" role="dialog" aria-label="Transaction detail">
      <div class="row" style="justify-content:space-between">
        <span class="pill" [class.warn]="waiting()" [class.ok]="!waiting()">{{
          waiting() ? 'Needs review' : 'Reviewed'
        }}</span>
        <button class="btn sm" type="button" (click)="closed.emit()">Close</button>
      </div>
      <div>
        <div class="desc" style="font-size:18px">{{ t.payee_name || t.description_raw }}</div>
        <div class="amt-big" [class.pos]="t.amount > 0">{{ money(t.amount, true) }}</div>
        <div class="sub num" style="font-size:12px">{{ t.description_raw }}</div>
      </div>
      <dl class="kv">
        <dt>Date</dt>
        <dd>{{ longDate(t.txn_date) }}</dd>
        <dt>Account</dt>
        <dd style="font-family:var(--f-body)">
          @if (locked() || reconciled()) {
            {{ store.accountLabel(t.account_id) }}
          } @else {
            <select
              aria-label="Account"
              [ngModel]="t.account_id"
              (ngModelChange)="changeAccount($event)"
            >
              @for (a of store.accounts(); track a.id) {
                <option [ngValue]="a.id">{{ store.accountLabel(a.id) }}</option>
              }
            </select>
          }
        </dd>
        <dt>Source</dt>
        <dd style="font-family:var(--f-body)">{{ sourceLabel() }}</dd>
        <dt>Tax line</dt>
        <dd style="font-family:var(--f-body)">{{ taxLine() }}</dd>
        @if (deductible() !== null) {
          <dt>Deductible amount</dt>
          <dd>{{ money(deductible()!) }}</dd>
        }
      </dl>
      @if (reconciled()) {
        <div class="callout" role="status">
          <b>This transaction is reconciled.</b> It was matched to a bank statement. You can still
          change the category, but changing it now won't change the statement. To change the amount,
          the date or to delete it, undo that reconciliation first on the account page.
        </div>
      }
      @if (locked()) {
        <div class="callout" role="status">
          <b>This transaction is locked.</b> It is in a month you closed (through
          {{ longDate(store.closedThrough()!) }}), so it can't be changed or deleted. To change it,
          reopen the month in
          <a routerLink="/settings" (click)="closed.emit()">Settings, Close the books</a>.
        </div>
      }
      <fieldset class="plain" [disabled]="locked()">
        @if (t.owner_paid) {
          <div class="field">
            <span class="lbl-sm">Reimbursement</span>
            @if (repayment(); as r) {
              <span
                >Paid back by the {{ money(-r.amount) }} transfer on
                {{ longDate(r.txn_date) }}.</span
              >
            } @else if (t.reimbursed_by) {
              <span>Reimbursed. The transfer it was linked to has been removed.</span>
            } @else {
              <span>Not reimbursed yet.</span>
            }
            @if (t.reimbursed_by) {
              <div>
                <button class="btn sm" type="button" (click)="unreimburse(t.id)">
                  Mark as not reimbursed
                </button>
              </div>
            }
          </div>
        }
        @if (splitting()) {
          <app-splits-editor [txn]="t" (closed)="splitting.set(false)" />
        } @else if (t.is_split) {
          <div class="field">
            <span class="lbl-sm">Split across {{ lines().length }} categories</span>
            @for (l of lines(); track l.id) {
              <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                <span
                  >{{ store.categoryName(l.category_id) }}
                  @if (l.business_use_pct < 100) {
                    <span class="pill neutral" style="margin-left:6px"
                      >{{ l.business_use_pct }}% business</span
                    >
                  }
                  @if (l.memo) {
                    <small class="sub" style="display:block">{{ l.memo }}</small>
                  }
                </span>
                <span class="num">{{ money(l.amount, true) }}</span>
              </div>
            }
            <button
              class="btn sm"
              type="button"
              style="justify-self:start"
              (click)="splitting.set(true)"
            >
              Edit split
            </button>
          </div>
        } @else {
          <div class="field">
            <label for="dCat">Category</label>
            <app-category-select
              selectId="dCat"
              [preferKind]="t.amount > 0 ? 'income' : 'expense'"
              [value]="currentCategory()"
              (valueChange)="setCategory($event)"
            />
          </div>
          @if (t.amount < 0) {
            <div class="field">
              <label for="dUse">Business use</label>
              <select
                id="dUse"
                [ngModel]="t.business_use_pct"
                (ngModelChange)="save({ business_use_pct: +$event })"
              >
                @for (u of [100, 75, 50, 25]; track u) {
                  <option [ngValue]="u">{{ u }}%</option>
                }
              </select>
            </div>
          }
          <button
            class="btn sm"
            type="button"
            style="justify-self:start"
            (click)="splitting.set(true)"
          >
            Split across categories
          </button>
        }
        @if (t.amount < 0 && category()?.kind === 'expense') {
          <div class="field">
            <label for="dHome">Home office utility bill</label>
            <select
              id="dHome"
              [ngModel]="t.home_expense_kind === 'utilities' ? 'utilities' : ''"
              (ngModelChange)="save({ home_expense_kind: $event || null })"
            >
              <option value="">No</option>
              <option value="utilities">Yes, a utility bill (water, gas, electric)</option>
            </select>
            @if (t.home_expense_kind === 'utilities') {
              <span class="sub" style="font-size: 13px">
                Counted in Reports under Home office, at your business share. Not deducted again
                under its category.
              </span>
            }
          </div>
        }
        @if (t.amount < 0 && category()?.kind === 'expense') {
          <div class="field">
            <span class="lbl-sm">Equipment</span>
            @if (t.fixed_asset_id) {
              <span class="sub" style="font-size: 13px">
                Counted as a fixed asset and depreciated over several years, not deducted at once.
                See Reports.
              </span>
              <button
                class="btn sm"
                type="button"
                style="justify-self: start"
                (click)="unlinkAsset(t)"
              >
                Deduct it as an expense instead
              </button>
            } @else {
              <button
                class="btn sm"
                type="button"
                style="justify-self: start"
                (click)="makeAsset(t)"
              >
                Make this a fixed asset
              </button>
            }
          </div>
        }
        @if (category()?.code === 'estimated_tax') {
          <div class="field">
            <label for="dKind">Paid to</label>
            <select
              id="dKind"
              [ngModel]="t.tax_payment_kind ?? 'federal'"
              (ngModelChange)="save({ tax_payment_kind: $event })"
            >
              <option value="federal">Federal (IRS)</option>
              <option value="state">State (not counted in the federal safe harbor)</option>
            </select>
          </div>
        }
        <div class="field">
          <label for="dMemo">Notes</label>
          <input
            id="dMemo"
            [ngModel]="t.memo"
            (change)="save({ memo: $any($event.target).value || null })"
            [placeholder]="isMeal() ? 'Who attended and the business purpose' : 'Add a note'"
          />
        </div>
        <div class="field">
          <span class="lbl-sm">Receipts and documents</span>
          @for (f of docs(); track f.id) {
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
              <a
                [routerLink]="['/files']"
                [queryParams]="{ open: f.id }"
                style="word-break:break-all;font-size:13px"
                >{{ f.file_name }}</a
              >
              <button class="btn ghost sm" type="button" (click)="unlink(f.id)">Unlink</button>
            </div>
          } @empty {
            <span class="sub" style="font-size:13px">None attached.</span>
          }
          <label class="btn sm" style="justify-self:start"
            >Attach a file<input type="file" hidden (change)="attach($event)"
          /></label>
        </div>
      </fieldset>
      @if (t.ai_reason) {
        <div class="ai-line">
          <span class="ai-dot">R</span><span>{{ t.ai_reason }}</span>
        </div>
      }
      <div class="row">
        @if (waiting()) {
          <button class="btn primary" type="button" [disabled]="locked()" (click)="accept()">
            Accept {{ store.categoryName(currentCategory()) }}
          </button>
        }
        <button class="btn" type="button" (click)="ruleOpen.set(true)">Make rule</button>
        <button
          class="btn"
          type="button"
          style="margin-left:auto;color:var(--expense)"
          [disabled]="locked() || reconciled()"
          [attr.title]="
            locked()
              ? 'This month is closed. Reopen it to delete this.'
              : reconciled()
                ? 'Reconciled. Undo the reconciliation to delete this.'
                : null
          "
          (click)="remove()"
        >
          Delete
        </button>
      </div>
    </aside>
    @if (ruleOpen()) {
      <app-rule-dialog
        [txn]="t"
        [startCategory]="currentCategory()"
        (closed)="ruleOpen.set(false)"
      />
    }
  }`,
})
export class TxnDrawer {
  readonly txnId = input.required<string>();
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly ruleOpen = signal(false);
  protected readonly splitting = signal(false);
  protected readonly lines = computed(() => this.store.splitsFor(this.txnId()));

  protected readonly txn = computed(() =>
    this.store.transactions().find((t) => t.id === this.txnId()),
  );
  protected readonly reconciled = computed(() => this.txn()?.status === 'reconciled');
  protected readonly repayment = computed(() => {
    const id = this.txn()?.reimbursed_by;
    return id ? this.store.ledger().find((t) => t.id === id) : undefined;
  });
  protected readonly locked = computed(() => {
    const t = this.txn();
    return !!t && this.store.isLocked(t);
  });
  protected readonly waiting = computed(() => this.txn()?.review_status === 'needs_review');
  protected readonly currentCategory = computed(() => {
    const t = this.txn();
    return t ? (t.category_id ?? t.suggested_category_id) : null;
  });
  protected readonly category = computed(() =>
    this.store.categoryById().get(this.currentCategory() ?? ''),
  );
  protected async unreimburse(id: string): Promise<void> {
    await this.store.unlinkReimbursement(id);
    this.toast.show('Marked as not reimbursed');
  }

  protected async makeAsset(t: Transaction): Promise<void> {
    try {
      await this.store.addFixedAsset(
        {
          name: t.payee_name || t.description_raw || 'Equipment',
          date_acquired: t.txn_date,
          cost: Math.abs(t.amount),
          placed_in_service: t.txn_date,
        },
        t.id,
      );
      this.toast.show('Added to fixed assets. Edit it in Reports.');
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not add the asset');
    }
  }

  protected async unlinkAsset(t: Transaction): Promise<void> {
    const id = t.fixed_asset_id;
    if (!id) return;
    try {
      await this.store.deleteFixedAsset(id);
      this.toast.show('Back to a normal expense');
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not change it');
    }
  }

  protected readonly isMeal = computed(() => this.category()?.code === 'meals');
  protected readonly taxLine = computed(() => {
    const c = this.category();
    if (!c) return 'Not categorized';
    if (categoryGroup(c) === 'transfer') return 'Transfer, not part of profit';
    if (c.kind === 'non_pl') return 'Not part of profit';
    return /^\d/.test(c.schedule_c_line ?? '')
      ? `Schedule C line ${c.schedule_c_line}`
      : (c.schedule_c_line ?? '');
  });
  protected readonly deductible = computed(() => {
    const t = this.txn();
    const c = this.category();
    if (!t || !c || c.kind !== 'expense' || t.amount >= 0) return null;
    return (-t.amount * c.deductible_pct * t.business_use_pct) / 10000;
  });
  protected readonly sourceLabel = computed(() => {
    const s = this.txn()?.source;
    return {
      bank_feed: 'Bank feed',
      upload: 'CSV import',
      manual: 'Added by hand',
      mcp: 'Added from claude.ai',
    }[s ?? 'manual'];
  });

  protected readonly docs = computed(() => {
    this.store.fileLinks();
    return this.store.filesFor(this.txnId());
  });

  /** Files the picked document next to the transaction's category and links it. */
  protected async attach(e: Event): Promise<void> {
    const el = e.target as HTMLInputElement;
    const file = el.files?.[0];
    el.value = '';
    const t = this.txn();
    if (!file || !t) return;
    const { hash, existing } = await this.store.findDuplicate(file);
    if (existing) {
      await this.store.linkFile(t.id, existing.id);
      this.toast.show(`Linked ${existing.file_name}`);
      return;
    }
    const vendor = t.payee_name || t.description_raw || 'Document';
    const kind = t.amount > 0 ? 'invoice' : 'receipt';
    const folder = folderForCategory(this.category());
    const name = fileNameFor(
      { date: t.txn_date, vendor, amount: t.amount, kind },
      extensionOf(file.name),
    );
    await this.store.saveFile(file, {
      file_name: name,
      original_name: file.name,
      folder_path: folder,
      kind,
      vendor_name: vendor,
      amount: t.amount,
      doc_date: t.txn_date,
      transaction_id: t.id,
      hash,
    });
    this.toast.show(`Attached and filed in ${folder.split('/').join(' / ')}`);
  }

  protected async unlink(fileId: string): Promise<void> {
    await this.store.unlinkFile(this.txnId(), fileId);
    this.toast.show('Unlinked. The file stays in Files.');
  }

  protected closeIfTop(): void {
    if (!this.ruleOpen()) this.closed.emit();
  }

  protected async save(patch: Parameters<BooksStore['updateTransaction']>[1]): Promise<void> {
    await this.store.updateTransaction(this.txnId(), patch);
  }

  protected async changeAccount(accountId: string): Promise<void> {
    if (!accountId || accountId === this.txn()?.account_id) return;
    await this.save({ account_id: accountId });
    this.toast.show(`Moved to ${this.store.accountLabel(accountId)}`);
  }

  protected async setCategory(id: string | null): Promise<void> {
    const t = this.txn();
    if (!t || !id) return;
    // While waiting, the pick becomes the suggestion; once reviewed it is the category.
    await this.save(
      t.review_status === 'needs_review'
        ? { suggested_category_id: id, ai_reason: 'Chosen by you.' }
        : { category_id: id },
    );
    this.toast.show(`Category set to ${this.store.categoryName(id)}`);
  }

  protected async accept(): Promise<void> {
    const t = this.txn();
    if (!t) return;
    await this.store.accept(t, this.currentCategory());
    this.toast.show(`Filed as ${this.store.categoryName(this.currentCategory())}`);
  }

  protected async remove(): Promise<void> {
    await this.store.deleteTransaction(this.txnId());
    this.toast.show('Transaction deleted');
    this.closed.emit();
  }
}
