import { Routes } from '@angular/router';
import { setupDone, signedIn } from './core/guards';
import { Shell } from './layout/shell';

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./pages/login').then((m) => m.Login) },
  {
    path: 'reset-password',
    loadComponent: () => import('./pages/reset-password').then((m) => m.ResetPassword),
  },
  {
    path: 'connect-claude',
    canActivate: [signedIn, setupDone],
    loadComponent: () => import('./pages/connect-claude').then((m) => m.ConnectClaude),
  },
  {
    path: 'invite',
    canActivate: [signedIn],
    loadComponent: () => import('./pages/invite').then((m) => m.Invite),
  },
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
      {
        path: 'dashboard',
        loadComponent: () => import('./pages/dashboard/dashboard').then((m) => m.Dashboard),
      },
      {
        path: 'review',
        loadComponent: () => import('./pages/review/review').then((m) => m.Review),
      },
      { path: 'transactions', pathMatch: 'full', redirectTo: 'transactions/expenses' },
      {
        path: 'transactions/income',
        data: { kind: 'income' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      {
        path: 'transactions/expenses',
        data: { kind: 'expense' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      {
        path: 'transactions/transfers',
        data: { kind: 'transfer' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      {
        path: 'transactions/recurring',
        data: { kind: 'recurring' },
        loadComponent: () =>
          import('./pages/transactions/transactions').then((m) => m.Transactions),
      },
      // Old addresses keep working.
      { path: 'income', redirectTo: 'transactions/income' },
      { path: 'expenses', redirectTo: 'transactions/expenses' },
      {
        path: 'accounts',
        loadComponent: () => import('./pages/accounts/accounts').then((m) => m.Accounts),
      },
      {
        path: 'accounts/:id',
        loadComponent: () => import('./pages/accounts/account-detail').then((m) => m.AccountDetail),
      },
      {
        path: 'accounts/:id/reconcile',
        loadComponent: () => import('./pages/accounts/reconcile').then((m) => m.Reconcile),
      },
      {
        path: 'import',
        loadComponent: () => import('./pages/import/guided-import').then((m) => m.GuidedImport),
      },
      {
        path: 'files',
        loadComponent: () => import('./pages/files/files').then((m) => m.Files),
      },
      {
        path: 'reports',
        loadComponent: () => import('./pages/reports/reports').then((m) => m.Reports),
      },
      {
        path: 'reports/estimated-tax',
        loadComponent: () =>
          import('./pages/reports/estimated-tax-sheet').then((m) => m.EstimatedTaxSheet),
      },
      {
        path: 'settings',
        loadComponent: () => import('./pages/settings/settings').then((m) => m.Settings),
      },
      { path: 'more', loadComponent: () => import('./pages/more').then((m) => m.More) },
    ],
  },
  { path: '**', redirectTo: '' },
];
