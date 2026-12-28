import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { money } from '../../core/format';
import { Account } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { AccountForm, accountTypeLabel } from '../../shared/account-form';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';
import { readGuided } from '../../core/guided-import-state';

@Component({
  selector: 'app-accounts',
  imports: [RouterLink, PageHead, AccountForm, Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-page-head
      title="Accounts"
      sub="Bank, card and payment accounts. Bank feeds are managed in Settings."
    >
      <a class="btn" routerLink="/import">Import your data</a>
      <button class="btn primary" type="button" (click)="adding.set(true)">Add account</button>
    </app-page-head>
    @if (!guidedFinished()) {
      <p class="sub" role="note">
        Loading your first data? <a routerLink="/import">Import your data</a> shows the order that
        keeps duplicates out: accounts, then bank connections, then files.
      </p>
    }
    @if (store.accounts().length) {
      <div class="grid g-kpi" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">
        @for (a of store.accounts(); track a.id) {
          <a
            class="panel acct-card"
            [routerLink]="a.id"
            style="text-decoration:none;color:inherit"
            [style.opacity]="a.is_active ? 1 : 0.6"
          >
            <div class="row" style="justify-content:space-between; flex-wrap: wrap">
              <span class="desc">{{ a.name }}</span>
              <span class="pill" [class.ok]="isFeed(a)" [class.info]="!isFeed(a)">{{
                sourceLabel(a)
              }}</span>
            </div>
            <span class="num" style="color:var(--faint)"
              >{{ a.institution_name }} {{ a.mask_last4 ? '••' + a.mask_last4 : '' }}</span
            >
            <span class="acct-bal">{{ money(store.balance(a.id)) }}</span>
            <small style="color:var(--muted)"
              >{{ typeLabel(a.type) }}{{ a.is_active ? '' : ' · Closed' }}</small
            >
          </a>
        }
      </div>
    } @else {
      <div class="panel empty">
        No accounts yet. Add your business checking account to get started.
      </div>
    }
    @if (adding()) {
      <app-modal title="Add account" (closed)="adding.set(false)">
        <app-account-form
          submitLabel="Add account"
          (saved)="add($event)"
          (cancelled)="adding.set(false)"
        />
      </app-modal>
    }`,
})
export class Accounts {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly adding = signal(false);
  protected guidedFinished(): boolean {
    return readGuided(this.store.business()?.id).finished;
  }
  protected readonly money = money;
  protected readonly typeLabel = accountTypeLabel;

  protected isFeed(a: Account): boolean {
    return a.source === 'teller' || a.source === 'plaid' || a.source === 'simplefin';
  }

  protected sourceLabel(a: Account): string {
    if (this.isFeed(a)) return 'Bank feed';
    return a.source === 'upload' ? 'CSV import' : 'Manual';
  }

  protected async add(input: Partial<Account>): Promise<void> {
    const a = await this.store.addAccount({ ...input, source: 'manual' });
    this.adding.set(false);
    this.toast.show(`${a.name} added`);
  }
}
