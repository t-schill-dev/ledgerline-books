import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { BACKEND, Backend } from './backend';
import { BooksStore } from './books.store';
import { setupDone } from './guards';
import { LocalBackend } from './local-backend';
import { Business } from './models';
import { inviteProblem, isEmail, normalizeEmail, pickBusiness, roleIn } from './roles';
import { SupabaseBackend } from './supabase-backend';

const biz = (id: string, owner: string, done: boolean): Business => ({
  id,
  owner_id: owner,
  legal_name: id,
  entity_type: 'smllc',
  tax_form: 'schedule_c',
  accounting_method: 'cash',
  books_closed_through: null,
  setup_completed_at: done ? '2026-01-01T00:00:00Z' : null,
  created_at: '2026-01-01T00:00:00Z',
});

describe('which business opens', () => {
  it('opens the one invited to when the person owns nothing', () => {
    const b = biz('theirs', 'owner1', true);
    expect(pickBusiness('me', [b])).toBe(b);
    expect(roleIn('me', b)).toBe('assistant');
  });

  it('opens own finished books first, then an invitation, then own unfinished setup', () => {
    const own = biz('own', 'me', true);
    const draft = biz('draft', 'me', false);
    const invited = biz('invited', 'owner1', true);
    expect(pickBusiness('me', [invited, own, draft])).toBe(own);
    expect(pickBusiness('me', [draft, invited])).toBe(invited);
    expect(pickBusiness('me', [draft])).toBe(draft);
    expect(pickBusiness('me', [])).toBeNull();
  });

  it('knows the owner', () => {
    expect(roleIn('me', biz('x', 'me', true))).toBe('owner');
    expect(roleIn(undefined, biz('x', 'me', true))).toBeNull();
    expect(roleIn('me', null)).toBeNull();
  });
});

describe('inviting by email', () => {
  it('lower-cases and checks the address', () => {
    expect(normalizeEmail('  Helper@Example.COM ')).toBe('helper@example.com');
    expect(isEmail('a@b.co')).toBe(true);
    expect(isEmail('a@b')).toBe(false);
  });

  it('explains why an address cannot be invited', () => {
    expect(inviteProblem('', 'me@x.com', [])).toMatch(/Enter/);
    expect(inviteProblem('nope', 'me@x.com', [])).toMatch(/email address/);
    expect(inviteProblem('ME@x.com', 'me@x.com', [])).toMatch(/own address/);
    expect(inviteProblem('a@x.com', 'me@x.com', ['A@x.com'])).toMatch(/already/);
    expect(inviteProblem('a@x.com', 'me@x.com', ['b@x.com'])).toBe('');
  });
});

describe('demo mode', () => {
  it('has no invitations and nobody to invite', async () => {
    const db: Backend = new LocalBackend();
    expect(await db.pendingInvites()).toEqual([]);
    await expect(db.acceptInvite('x')).rejects.toThrow(/Demo mode/);
  });
});

describe('SupabaseBackend invitations', () => {
  it('reads invitations and accepts one through the database functions', async () => {
    const calls: [string, unknown][] = [];
    const client = {
      rpc: async (name: string, args?: unknown) => {
        calls.push([name, args]);
        return {
          data: name === 'accept_invite' ? 'biz-1' : [{ id: 'i1', business_name: 'Acme' }],
          error: null,
        };
      },
    };
    const db = new SupabaseBackend('u', 'k', client as never);
    expect((await db.pendingInvites())[0].business_name).toBe('Acme');
    expect(await db.acceptInvite('i1')).toBe('biz-1');
    expect(calls).toEqual([
      ['my_pending_invites', undefined],
      ['accept_invite', { invite_id: 'i1' }],
    ]);
  });
});

describe('store with an assistant login', () => {
  function backend(opts: { business: Business | null; invites?: unknown[] }): Backend {
    const base = new LocalBackend();
    return Object.assign(Object.create(base), {
      mode: 'supabase',
      currentUser: async () => ({ id: 'me', email: 'me@x.com' }),
      pendingInvites: async () => opts.invites ?? [],
      select: async (table: string) =>
        table === 'businesses'
          ? opts.business
            ? [opts.business]
            : []
          : table === 'tax_parameters'
            ? [{ year: 2026 }]
            : [],
    }) as Backend;
  }

  async function guard(b: Backend): Promise<unknown> {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: BACKEND, useValue: b }],
    });
    return TestBed.runInInjectionContext(() => setupDone({} as never, {} as never));
  }

  it('lets an assistant straight into the owner’s finished books, as assistant', async () => {
    const r = await guard(backend({ business: biz('theirs', 'owner1', true) }));
    expect(r).toBe(true);
    const store = TestBed.inject(BooksStore);
    expect(store.role()).toBe('assistant');
    expect(store.isOwner()).toBe(false);
  });

  it('sends a new login with an invitation to the invitation page, not the setup wizard', async () => {
    const r = await guard(
      backend({ business: null, invites: [{ id: 'i1', business_name: 'Acme' }] }),
    );
    expect(TestBed.inject(Router).serializeUrl(r as UrlTree)).toBe('/invite');
  });

  it('sends a new login with no invitation to setup', async () => {
    const r = await guard(backend({ business: null }));
    expect(TestBed.inject(Router).serializeUrl(r as UrlTree)).toBe('/setup');
  });
});
