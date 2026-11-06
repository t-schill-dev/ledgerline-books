import { Routes } from '@angular/router';
import { setupDone, signedIn } from './core/guards';
import { Shell } from './layout/shell';

const placeholder = (path: string, title: string) => ({
  path,
  data: { title },
  loadComponent: () => import('./pages/placeholder').then((m) => m.Placeholder),
});

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./pages/login').then((m) => m.Login) },
  {
    path: 'setup',
    canActivate: [signedIn],
    loadComponent: () => import('./pages/setup/setup').then((m) => m.Setup),
  },
  {
    path: '',
    component: Shell,
    canActivate: [signedIn, setupDone],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      placeholder('dashboard', 'Dashboard'),
      {
        path: 'review',
        loadComponent: () => import('./pages/review/review').then((m) => m.Review),
      },
      {
        path: 'income',
        data: { kind: 'income' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      {
        path: 'expenses',
        data: { kind: 'expense' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      {
        path: 'accounts',
        loadComponent: () => import('./pages/accounts/accounts').then((m) => m.Accounts),
      },
      {
        path: 'accounts/:id',
        loadComponent: () => import('./pages/accounts/account-detail').then((m) => m.AccountDetail),
      },
      {
        path: 'files',
        loadComponent: () => import('./pages/files/files').then((m) => m.Files),
      },
      placeholder('reports', 'Reports'),
      {
        path: 'settings',
        loadComponent: () => import('./pages/settings/settings').then((m) => m.Settings),
      },
      { path: 'more', loadComponent: () => import('./pages/more').then((m) => m.More) },
    ],
  },
  { path: '**', redirectTo: '' },
];
