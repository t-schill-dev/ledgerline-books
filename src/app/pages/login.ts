import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PasswordInput } from '../shared/password-input';
import { ActivatedRoute, Router } from '@angular/router';
import { markActive } from '../core/activity';
import { APP_CONFIG } from '../core/app-config';
import { BooksStore } from '../core/books.store';
import { startGuest } from '../core/guest';
import { friendlyCodeError, isRecoveryCode, isTotpCode, totpDigits } from '../core/two-factor';

type Mode = 'in' | 'up' | 'reset' | 'code';

const TEXT: Record<Mode, { sub: string; submit: string }> = {
  in: { sub: 'Sign in to your books.', submit: 'Sign in' },
  up: { sub: 'Create your login.', submit: 'Create account' },
  reset: {
    sub: 'Enter your email and we’ll send a link to choose a new password.',
    submit: 'Send reset link',
  },
  code: {
    sub: 'One more step. Enter the 6-digit code from your authenticator app.',
    submit: 'Continue',
  },
};

@Component({
  selector: 'app-login',
  imports: [FormsModule, PasswordInput],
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
    @if (mode() !== 'code') {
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
    }
    @if (mode() === 'code') {
      <div class="field">
        @if (useRecovery()) {
          <label for="rc">Recovery code</label>
          <input
            id="rc"
            name="rc"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="a1b2-c3d4-e5f6-a7b8"
            [(ngModel)]="code"
          />
          <p class="sub" style="margin:6px 0 0;font-size:12px">
            A recovery code works one time and turns off your authenticator. You will set it up
            again right after.
          </p>
        } @else {
          <label for="otp">6-digit code</label>
          <input
            id="otp"
            name="otp"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="7"
            placeholder="123456"
            [(ngModel)]="code"
          />
        }
      </div>
    }
    @if (mode() !== 'reset' && mode() !== 'code') {
      <div class="field">
        <label for="pw">Password</label>
        <app-password-input
          inputId="pw"
          name="pw"
          [minLength]="minLength"
          [required]="true"
          [autocomplete]="mode() === 'in' ? 'current-password' : 'new-password'"
          [(value)]="password"
        />
      </div>
    }
    @if (message()) {
      <div [class]="isError() ? 'err' : 'callout'" role="status">{{ message() }}</div>
    }
    <button class="btn primary" type="submit" [disabled]="busy()">{{ text().submit }}</button>
    @if (mode() === 'code') {
      <button class="btn ghost" type="button" (click)="toggleRecovery()">
        {{ useRecovery() ? 'Use my authenticator app instead' : 'I lost my authenticator app' }}
      </button>
      <button class="btn ghost" type="button" (click)="cancelCode()">
        Use a different account
      </button>
    } @else if (mode() === 'in') {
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
  protected code = '';
  protected readonly useRecovery = signal(false);

  async ngOnInit(): Promise<void> {
    // A guest already has books in this tab; there's no login to show.
    if (this.store.isGuest) return void this.router.navigateByUrl('/');
    // Password already accepted (for example after a reload): only the code is left.
    await this.store.init();
    if (this.store.user() && this.store.mfa().needsCode) this.mode.set('code');
    if (this.route.snapshot.queryParamMap.get('reason') === 'idle' || this.store.signedOutIdle())
      this.message.set(
        `You were signed out after ${APP_CONFIG.idleSignOutMinutes} minutes without activity.`,
      );
  }

  protected setMode(m: Mode): void {
    this.mode.set(m);
    this.message.set('');
  }

  protected toggleRecovery(): void {
    this.useRecovery.update((v) => !v);
    this.code = '';
    this.message.set('');
  }

  /** Gives up on the code step: signs out so another account can sign in. */
  protected async cancelCode(): Promise<void> {
    await this.store.signOut();
    this.code = '';
    this.useRecovery.set(false);
    this.setMode('in');
  }

  /** The second step: a code from the authenticator app, or a recovery code. */
  private async submitCode(): Promise<void> {
    if (this.useRecovery()) {
      if (!isRecoveryCode(this.code))
        throw new Error('A recovery code has 16 letters and numbers, like a1b2-c3d4-e5f6-a7b8.');
      if (!(await this.store.backend.useRecoveryCode(this.code)))
        throw new Error('That recovery code is not right, or it was already used.');
      this.store.mfaTurnedOffByRecovery.set(true);
    } else {
      if (!isTotpCode(this.code)) throw new Error('Enter the 6 digits from your app.');
      await this.store.backend.mfaVerify(totpDigits(this.code));
    }
    this.code = '';
    await this.store.reload();
    await this.router.navigateByUrl(this.store.mfaTurnedOffByRecovery() ? '/settings' : '/');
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
      if (this.mode() === 'code') {
        await this.submitCode();
      } else if (this.mode() === 'in') {
        await this.store.signIn(this.email, this.password);
        this.password = '';
        if (this.store.mfa().needsCode) this.mode.set('code');
        else await this.router.navigateByUrl('/');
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
      this.message.set(
        this.mode() === 'code'
          ? friendlyCodeError(e)
          : e instanceof Error
            ? e.message
            : 'Something went wrong',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
