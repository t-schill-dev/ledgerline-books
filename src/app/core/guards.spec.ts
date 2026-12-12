import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { BACKEND, Backend } from './backend';
import { BooksStore } from './books.store';
import { signedIn } from './guards';
import { LocalBackend } from './local-backend';

/** A Supabase-like backend: signed in with a password, authenticator set up. */
function backendWith(needsCode: boolean): Backend {
  const base = new LocalBackend();
  return Object.assign(Object.create(base), {
    mode: 'supabase',
    currentUser: async () => ({ id: 'u1', email: 'a@b.c' }),
    mfaState: async () => ({ enrolled: true, needsCode, factorId: 'f1' }),
    select: async () => [],
  }) as Backend;
}

async function runGuard(needsCode: boolean): Promise<unknown> {
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: BACKEND, useValue: backendWith(needsCode) }],
  });
  return TestBed.runInInjectionContext(() => signedIn({} as never, {} as never));
}

describe('signedIn guard with two-factor sign-in', () => {
  it('sends a password-only session to the login page for the code', async () => {
    const r = await runGuard(true);
    expect(r).toBeInstanceOf(UrlTree);
    expect(TestBed.inject(Router).serializeUrl(r as UrlTree)).toBe('/login');
    expect(TestBed.inject(BooksStore).business()).toBeNull();
  });

  it('lets a session that passed the code step through', async () => {
    // The store fails to load tax figures from the empty fake, but the user is set.
    expect(await runGuard(false)).toBe(true);
  });
});
