import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { markActive } from '../core/activity';
import { APP_CONFIG } from '../core/app-config';
import { BooksStore } from '../core/books.store';
import { newPasswordProblem } from '../core/password';
import { PasswordInput } from '../shared/password-input';

/** Opened from the password reset email: choose a new password. */
@Component({
  selector: 'app-reset-password',
  imports: [FormsModule, RouterLink, PasswordInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="panel auth" (ngSubmit)="save()">
    <div>
      <h1>Ledgerline</h1>
      <p class="sub">Choose a new password.</p>
    </div>
    @if (state() === 'checking') {
      <p class="sub">Checking your link…</p>
    } @else if (state() === 'expired') {
      <div class="err" role="alert">
        This link has expired or was already used. Request a new one from the sign-in page.
      </div>
      <a class="btn" routerLink="/login">Back to sign in</a>
    } @else {
      <div class="field">
        <label for="rpNew">New password</label>
        <app-password-input
          inputId="rpNew"
          name="next"
          autocomplete="new-password"
          [(value)]="next"
        />
      </div>
      <div class="field">
        <label for="rpConfirm">New password again</label>
        <app-password-input
          inputId="rpConfirm"
          name="confirm"
          autocomplete="new-password"
          [(value)]="confirm"
        />
      </div>
      <p class="sub" style="margin:0;font-size:12px">At least {{ minLength }} characters.</p>
      @if (error()) {
        <div class="err" role="alert">{{ error() }}</div>
      }
      <button class="btn primary" type="submit" [disabled]="busy()">Save new password</button>
    }
  </form>`,
})
export class ResetPassword implements OnInit {
  private readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  protected readonly minLength = APP_CONFIG.minPasswordLength;
  protected readonly state = signal<'checking' | 'ready' | 'expired'>('checking');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected next = '';
  protected confirm = '';

  async ngOnInit(): Promise<void> {
    // The Supabase client signs in from the link in the address bar while starting up.
    const user = await this.store.backend.currentUser().catch(() => null);
    this.state.set(user && !this.store.isDemo ? 'ready' : 'expired');
  }

  protected async save(): Promise<void> {
    const problem = newPasswordProblem(this.next, this.confirm);
    if (problem) return this.error.set(problem);
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.backend.setNewPassword(this.next);
      markActive();
      await this.store.reload();
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the password');
    } finally {
      this.busy.set(false);
    }
  }
}
