import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { BooksStore } from '../core/books.store';
import { endGuest } from '../core/guest';
import { Toast } from '../shared/toast.service';
import { Icon } from './icon';

interface NavItem {
  path: string;
  label: string;
  icon: string;
}

const NAV: NavItem[] = [
  { path: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { path: 'review', label: 'Review', icon: 'review' },
  { path: 'income', label: 'Income', icon: 'income' },
  { path: 'expenses', label: 'Expenses', icon: 'expenses' },
  { path: 'accounts', label: 'Accounts', icon: 'accounts' },
  { path: 'files', label: 'Files', icon: 'files' },
  { path: 'reports', label: 'Reports', icon: 'reports' },
  { path: 'settings', label: 'Settings', icon: 'settings' },
];
const TABS = ['dashboard', 'review', 'expenses', 'accounts', 'reports'];

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
  styles: `
    .guest-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 16px;
    }
  `,
})
export class Shell {
  protected readonly store = inject(BooksStore);
  protected readonly toast = inject(Toast);
  private readonly router = inject(Router);

  protected async signOut(): Promise<void> {
    await this.store.signOut();
    await this.router.navigateByUrl('/login');
  }

  /** Throws the sample books away and reloads, so the app is back on the real login. */
  protected exitGuest(): void {
    endGuest();
    location.assign('/login');
  }
  protected readonly nav = NAV;
  protected readonly tabs = NAV.filter((n) => TABS.includes(n.path));
  protected readonly businessLine = computed(() => {
    const b = this.store.business();
    if (!b) return 'Bookkeeping';
    const form = b.tax_form === 'schedule_c' ? 'Schedule C' : b.tax_form.toUpperCase();
    return `${b.legal_name} · ${form} · ${b.accounting_method === 'cash' ? 'Cash' : 'Accrual'} basis`;
  });
}
