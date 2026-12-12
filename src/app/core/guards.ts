import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { BooksStore } from './books.store';
import { isGuest } from './guest';

// inject() only works before the first await, so guards grab what they need up front.

/** Pages inside the app need a signed-in user (always true in demo mode). */
export const signedIn: CanActivateFn = async () => {
  const store = inject(BooksStore);
  const router = inject(Router);
  await store.init();
  return store.user() ? true : router.parseUrl('/login');
};

/** The app pages need a finished setup; until then the wizard opens. */
export const setupDone: CanActivateFn = async () => {
  const store = inject(BooksStore);
  const router = inject(Router);
  await store.init();
  if (isGuest() && !store.setupDone()) {
    const { setUpGuestBooks } = await import('../data/guest-setup');
    await setUpGuestBooks(store);
  }
  if (store.setupDone()) return true;
  // Invited to someone's books and none of their own yet: show the invitation first.
  return router.parseUrl(store.myInvites().length ? '/invite' : '/setup');
};
