import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PasswordInput } from '../../shared/password-input';
import { APP_CONFIG } from '../../core/app-config';
import { BooksStore } from '../../core/books.store';
import { newPasswordProblem } from '../../core/password';
import { Toast } from '../../shared/toast.service';

/** Settings → Sign-in: change the password of the signed-in owner. */
@Component({
  selector: 'app-password-panel',
  imports: [FormsModule, PasswordInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Sign-in</h2>
    </div>
    @if (store.isDemo) {
      <p class="sub" style="margin:0">Demo mode has no login, so there is no password to change.</p>
    } @else {
      <p class="sub" style="margin:0 0 12px">
        Signed in as <b>{{ store.user()?.email }}</b
        >.
      </p>
      <form class="grid" style="gap:12px;max-width:420px" (ngSubmit)="save()">
        <div class="field">
          <label for="pwCur">Current password</label>
          <app-password-input
            inputId="pwCur"
            name="current"
            autocomplete="current-password"
            [(value)]="current"
          />
        </div>
        <div class="field">
          <label for="pwNew">New password</label>
          <app-password-input
            inputId="pwNew"
            name="next"
            autocomplete="new-password"
            [(value)]="next"
          />
        </div>
        <div class="field">
          <label for="pwConfirm">New password again</label>
          <app-password-input
            inputId="pwConfirm"
            name="confirm"
            autocomplete="new-password"
            [(value)]="confirm"
          />
        </div>
        <p class="sub" style="margin:0;font-size:12px">
          At least {{ minLength }} characters. Other devices stay signed in until they sign out or
          reach the {{ idleMinutes }}-minute idle limit.
        </p>
        @if (error()) {
          <div class="err" role="alert">{{ error() }}</div>
        }
        <div>
          <button class="btn primary" type="submit" [disabled]="busy()">Change password</button>
        </div>
      </form>
    }`,
})
export class PasswordPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly minLength = APP_CONFIG.minPasswordLength;
  protected readonly idleMinutes = APP_CONFIG.idleSignOutMinutes;
  protected current = '';
  protected next = '';
  protected confirm = '';
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected async save(): Promise<void> {
    const problem = !this.current
      ? 'Enter your current password'
      : newPasswordProblem(this.next, this.confirm, this.current);
    if (problem) return this.error.set(problem);
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.backend.changePassword(this.current, this.next);
      this.current = this.next = this.confirm = '';
      this.toast.show('Password changed');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not change the password');
    } finally {
      this.busy.set(false);
    }
  }
}
