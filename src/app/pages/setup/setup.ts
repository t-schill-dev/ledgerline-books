import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { categoryGroup } from '../../core/categories';
import { money } from '../../core/format';
import { Account, Business, FilingStatus } from '../../core/models';
import { AccountForm, accountTypeLabel } from '../../shared/account-form';

const STEPS = ['Your business', 'Your accounts', 'Categories', 'Ready'];

/** Four-step first-run wizard: business profile, accounts, categories, done. */
@Component({
  selector: 'app-setup',
  imports: [FormsModule, AccountForm],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './setup.html',
})
export class Setup implements OnInit {
  protected readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  protected readonly steps = STEPS;
  protected readonly step = signal(0);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly addingAccount = signal(false);
  protected readonly money = money;
  protected readonly typeLabel = accountTypeLabel;

  protected profile = {
    legal_name: '',
    full_name: '',
    entity_type: 'smllc' as Business['entity_type'],
    tax_form: 'schedule_c' as Business['tax_form'],
    accounting_method: 'cash' as Business['accounting_method'],
    filing_status: 'single' as FilingStatus,
    state: '',
  };

  protected readonly categoryGroups = computed(() => {
    const cats = this.store.activeCategories().filter((c) => c.is_system);
    return [
      { label: 'Income', items: cats.filter((c) => c.kind === 'income') },
      {
        label: 'Expenses (Schedule C)',
        items: cats.filter((c) => c.kind === 'expense' || c.kind === 'cogs'),
      },
      { label: 'Transfer', items: cats.filter((c) => categoryGroup(c) === 'transfer') },
      {
        label: 'Not part of profit',
        items: cats.filter((c) => c.kind === 'non_pl' && categoryGroup(c) !== 'transfer'),
      },
    ];
  });

  ngOnInit(): void {
    const b = this.store.business();
    const p = this.store.profile();
    if (b)
      Object.assign(this.profile, {
        legal_name: b.legal_name,
        entity_type: b.entity_type,
        tax_form: b.tax_form,
        accounting_method: b.accounting_method,
      });
    if (p)
      Object.assign(this.profile, {
        full_name: p.full_name,
        filing_status: p.filing_status,
        state: p.state ?? '',
      });
    if (b) this.step.set(1);
  }

  protected entityChanged(): void {
    // Single-member LLCs and sole proprietors file Schedule C unless they elect S-corp.
    const map: Record<string, Business['tax_form']> = {
      sole_prop: 'schedule_c',
      smllc: 'schedule_c',
      multi_llc: '1065',
      s_corp: '1120s',
      c_corp: '1120',
    };
    this.profile.tax_form = map[this.profile.entity_type];
  }

  protected async saveProfile(): Promise<void> {
    if (!this.profile.legal_name.trim()) return this.error.set('Enter the business name.');
    await this.run(async () => {
      await this.store.saveBusinessProfile({
        ...this.profile,
        legal_name: this.profile.legal_name.trim(),
        state: this.profile.state.trim().toUpperCase() || null,
      });
      this.step.set(1);
    });
  }

  protected async addAccount(input: Partial<Account>): Promise<void> {
    await this.run(async () => {
      await this.store.addAccount({ ...input, source: 'manual' });
      this.addingAccount.set(false);
    });
  }

  protected async finish(): Promise<void> {
    await this.run(async () => {
      await this.store.completeSetup();
      await this.router.navigateByUrl('/dashboard');
    });
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await fn();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}
