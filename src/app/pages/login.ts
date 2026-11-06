import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { markActive } from '../core/activity';
import { APP_CONFIG } from '../core/app-config';
import { BooksStore } from '../core/books.store';
import { startGuest } from '../core/guest';

type Mode = 'in' | 'up' | 'reset';

const TEXT: Record<Mode, { sub: string; submit: string }> = {
  in: { sub: 'Sign in to your books.', submit: 'Sign in' },
  up: { sub: 'Create your login.', submit: 'Create account' },
  reset: {
    sub: 'Enter your email and we’ll send a link to choose a new password.',
    submit: 'Send reset link',
  },
};

@Component({
  selector: 'app-login',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .guest {
      display: grid;
      gap: 6px;
      padding-top: 14px;
      border-top: 1px solid var(--line);
      text-align: center;
    }
    .guest .sub {
      margin: 0;
      font-size: 12px;
    }
  `,
  template: `<form class="panel auth" (ngSubmit)="submit()">
    <div>
      <h1>Ledgerline</h1>
      <p class="sub">{{ text().sub }}</p>
    </div>
    <div class="field">
      <label for="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        autocomplete="email"
        required
        [(ngModel)]="email"
      />
    </div>
    @if (mode() !== 'reset') {
      <div class="field">
        <label for="pw">Password</label>
        <input
          id="pw"
          name="pw"
          type="password"
          [attr.minlength]="minLength"
          required
          [attr.autocomplete]="mode() === 'in' ? 'current-password' : 'new-password'"
          [(ngModel)]="password"
        />
      </div>
    }
    @if (message()) {
      <div [class]="isError() ? 'err' : 'callout'" role="status">{{ message() }}</div>
    }
    <button class="btn primary" type="submit" [disabled]="busy()">{{ text().submit }}</button>
    @if (mode() === 'in') {
      <button class="btn ghost" type="button" (click)="setMode('reset')">Forgot password?</button>
      <button class="btn ghost" type="button" (click)="setMode('up')">
        New here? Create a login
      </button>
      <div class="guest">
        <button class="btn" type="button" (click)="tryAsGuest()">Try it with sample data</button>
        <p class="sub">No login needed. Made-up books, kept in this tab only.</p>
      </div>
    } @else {
      <button class="btn ghost" type="button" (click)="setMode('in')">Back to sign in</button>
    }
  </form>`,
})
export class Login implements OnInit {
  private readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly minLength = APP_CONFIG.minPasswordLength;
  protected email = '';
  protected password = '';
  protected readonly mode = signal<Mode>('in');
  protected readonly text = computed(() => TEXT[this.mode()]);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly isError = signal(false);

  ngOnInit(): void {
    // A guest already has books in this tab; there's no login to show.
    if (this.store.isGuest) return void this.router.navigateByUrl('/');
    if (this.route.snapshot.queryParamMap.get('reason') === 'idle' || this.store.signedOutIdle())
      this.message.set(
        `You were signed out after ${APP_CONFIG.idleSignOutMinutes} minutes without activity.`,
      );
  }

  protected setMode(m: Mode): void {
    this.mode.set(m);
    this.message.set('');
  }

  /** Reloads into guest mode; the guard then sets up the sample books. */
  protected tryAsGuest(): void {
    startGuest();
    location.assign('/');
  }

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.message.set('');
    try {
      if (this.mode() === 'in') {
        await this.store.signIn(this.email, this.password);
        await this.router.navigateByUrl('/');
      } else if (this.mode() === 'reset') {
        await this.store.backend.sendPasswordReset(
          this.email.trim(),
          `${location.origin}/reset-password`,
        );
        this.isError.set(false);
        // Same answer whether or not the address has a login, so it can't be used to probe.
        this.message.set('If that email has a login, a reset link is on its way.');
      } else {
        const user = await this.store.backend.signUp(this.email, this.password);
        if (user) {
          markActive();
          await this.store.reload();
          await this.router.navigateByUrl('/');
        } else {
          this.isError.set(false);
          this.message.set('Check your email for a confirmation link, then sign in.');
          this.mode.set('in');
        }
      }
    } catch (e) {
      this.isError.set(true);
      this.message.set(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      this.busy.set(false);
    }
  }
}
