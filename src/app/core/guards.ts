import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { BooksStore } from './books.store';

// inject() only works before the first await, so guards grab what they need up front.

/** Pages inside the app need a signed-in user (always true in demo mode). */
export const signedIn: CanActivateFn = async () => {
  const store = inject(BooksStore);
  const router = inject(Router);
  await store.init();
  return store.user() ? true : router.parseUrl('/login');
};
