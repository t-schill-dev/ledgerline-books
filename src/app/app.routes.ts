import { Routes } from '@angular/router';
import { signedIn } from './core/guards';
import { Shell } from './layout/shell';

const placeholder = (path: string, title: string) => ({
  path,
  data: { title },
  loadComponent: () => import('./pages/placeholder').then((m) => m.Placeholder),
});

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./pages/login').then((m) => m.Login) },
  {
    path: '',
    component: Shell,
    canActivate: [signedIn],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      placeholder('dashboard', 'Dashboard'),
      placeholder('review', 'Review queue'),
      placeholder('income', 'Income'),
      placeholder('expenses', 'Expenses'),
      placeholder('accounts', 'Accounts'),
      placeholder('files', 'Files'),
      placeholder('reports', 'Reports'),
      placeholder('settings', 'Settings'),
      { path: 'more', loadComponent: () => import('./pages/more').then((m) => m.More) },
    ],
  },
  { path: '**', redirectTo: '' },
];
