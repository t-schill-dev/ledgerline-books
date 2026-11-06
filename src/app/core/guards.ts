import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { BooksStore } from './books.store';

/** Pages inside the app need a signed-in user (always true in demo mode). */
export const signedIn: CanActivateFn = async () => {
  const store = inject(BooksStore);
  await store.init();
  return store.user() ? true : inject(Router).parseUrl('/login');
};
