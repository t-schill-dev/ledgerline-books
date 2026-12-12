import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { BooksStore } from '../core/books.store';
import { longDate } from '../core/format';
import { PendingInvite } from '../core/models';

/** Shown to a signed-in person with no books of their own yet, who has been invited. */
@Component({
  selector: 'app-invite',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="panel auth">
    <div>
      <h1>You’re invited</h1>
      <p class="sub">Someone gave you access to their books.</p>
    </div>
    @for (i of store.myInvites(); track i.id) {
      <div class="callout">
        <b>{{ i.business_name }}</b> invited you as an assistant. You can work in all of the books.
        You can’t change the business or tax settings, or add or remove people. Invitation ends
        {{ longDate(i.expires_at.slice(0, 10)) }}.
        <div style="margin-top:10px">
          <button class="btn primary" type="button" [disabled]="busy()" (click)="accept(i)">
            Accept and open the books
          </button>
        </div>
      </div>
    } @empty {
      <p class="sub">There are no invitations for your email address right now.</p>
    }
    @if (error()) {
      <div class="err" role="alert">{{ error() }}</div>
    }
    <button class="btn ghost" type="button" (click)="startOwn()">
      Set up my own books instead
    </button>
  </div>`,
})
export class Invite {
  protected readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  protected readonly longDate = longDate;
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected async accept(i: PendingInvite): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.acceptInvite(i.id);
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not accept the invitation');
    } finally {
      this.busy.set(false);
    }
  }

  protected startOwn(): void {
    this.store.myInvites.set([]);
    void this.router.navigateByUrl('/setup');
  }
}
