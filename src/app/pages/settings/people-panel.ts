import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate } from '../../core/format';
import { inviteProblem, normalizeEmail, ROLE_LABEL } from '../../core/roles';
import { Toast } from '../../shared/toast.service';

/** Settings → People with access: the owner, assistants, and open invitations. */
@Component({
  selector: 'app-people-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  styles: `
    .person {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      padding: 10px 0;
      border-top: 1px solid var(--line);
    }
    .person .who {
      flex: 1;
      min-width: 200px;
      overflow-wrap: anywhere;
    }
    .invite-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: flex-end;
    }
  `,
  template: `<div class="panel-h">
      <h2>People with access</h2>
    </div>
    @if (store.isDemo) {
      <p class="sub" style="margin:0">
        Sharing your books is not available in demo mode. Demo mode has no logins, so there is
        nobody to invite. With a real login, the owner can give an assistant full access to the
        books through the assistant’s own account.
      </p>
    } @else {
      <p class="sub" style="margin:0 0 8px">
        An assistant signs in with their own login and can work in all of your books. They can’t
        change the business or tax settings, see backups, or add or remove people.
      </p>
      <div>
        @for (m of people(); track m.id) {
          <div class="person">
            <div class="who">
              <b>{{ m.email ?? 'Unknown email' }}</b>
              @if (m.user_id === store.user()?.id) {
                <span class="sub"> (you)</span>
              }
            </div>
            <span
              class="pill"
              [class.info]="m.role === 'owner'"
              [class.neutral]="m.role !== 'owner'"
            >
              {{ roleLabel[m.role] }}
            </span>
            @if (m.role !== 'owner' && (store.isOwner() || m.user_id === store.user()?.id)) {
              <button
                class="btn sm"
                type="button"
                [disabled]="busy()"
                (click)="remove(m.id, m.email, m.user_id === store.user()?.id)"
              >
                {{ m.user_id === store.user()?.id ? 'Leave these books' : 'Remove access' }}
              </button>
            }
          </div>
        }
        @for (i of store.invites(); track i.id) {
          <div class="person">
            <div class="who">
              <b>{{ i.email }}</b>
              <span class="sub"> · invited, expires {{ longDate(i.expires_at.slice(0, 10)) }}</span>
            </div>
            <span class="pill warn">Waiting</span>
            @if (store.isOwner()) {
              <button class="btn sm" type="button" [disabled]="busy()" (click)="cancel(i.id)">
                Cancel invitation
              </button>
            }
          </div>
        }
      </div>
      @if (store.isOwner()) {
        <form style="margin-top:12px;max-width:520px" (ngSubmit)="invite()">
          <div class="invite-row">
            <div class="field" style="flex:1;min-width:220px">
              <label for="invEmail">Invite an assistant by email</label>
              <input
                id="invEmail"
                name="email"
                type="email"
                autocomplete="off"
                placeholder="name@example.com"
                [(ngModel)]="email"
              />
            </div>
            <button class="btn primary" type="submit" [disabled]="busy()">Invite</button>
          </div>
          @if (error()) {
            <div class="err" role="alert" style="margin-top:8px">{{ error() }}</div>
          }
          <p class="sub" style="font-size:12px;margin:8px 0 0">
            Ledgerline does not send an email, and nobody can create a login from the app. If they
            have no login yet, add it first in the Supabase dashboard (Authentication, Users, Add
            user) with exactly this address. They then sign in and see your invitation and accept
            it. It expires in 14 days. Check the address: whoever signs in with it can accept.
          </p>
        </form>
      }
    }`,
})
export class PeoplePanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  private readonly router = inject(Router);
  protected readonly roleLabel = ROLE_LABEL;
  protected readonly longDate = longDate;
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected email = '';

  /** The owner first, then assistants by date. */
  protected readonly people = computed(() =>
    [...this.store.members()].sort(
      (a, b) =>
        Number(b.role === 'owner') - Number(a.role === 'owner') ||
        a.created_at.localeCompare(b.created_at),
    ),
  );

  protected async invite(): Promise<void> {
    const taken = [
      ...this.store.members().map((m) => m.email ?? ''),
      ...this.store.invites().map((i) => i.email),
    ];
    const problem = inviteProblem(this.email, this.store.user()?.email ?? null, taken);
    if (problem) return this.error.set(problem);
    this.busy.set(true);
    this.error.set('');
    try {
      const email = normalizeEmail(this.email);
      await this.store.invitePerson(email);
      this.email = '';
      this.toast.show(`Invitation saved for ${email}`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the invitation');
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancel(id: string): Promise<void> {
    await this.run(() => this.store.cancelInvite(id), 'Invitation canceled');
  }

  protected async remove(id: string, email: string | null, self: boolean): Promise<void> {
    const msg = self
      ? 'Leave these books? You will lose access right away.'
      : `Remove access for ${email ?? 'this person'}? They are signed out of these books right away.`;
    if (!confirm(msg)) return;
    await this.run(
      async () => {
        await this.store.removeMember(id);
        if (self) {
          await this.store.reload();
          await this.router.navigateByUrl('/');
        }
      },
      self ? 'You left these books' : 'Access removed',
    );
  }

  private async run(work: () => Promise<void>, done: string): Promise<void> {
    this.busy.set(true);
    try {
      await work();
      this.toast.show(done);
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      this.busy.set(false);
    }
  }
}
