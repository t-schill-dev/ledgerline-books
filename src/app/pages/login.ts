import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { markActive } from '../core/activity';
import { APP_CONFIG } from '../core/app-config';
import { BooksStore } from '../core/books.store';

@Component({
  selector: 'app-login',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="panel auth" (ngSubmit)="submit()">
    <div>
      <h1>Ledgerline</h1>
      <p class="sub">{{ mode() === 'in' ? 'Sign in to your books.' : 'Create your login.' }}</p>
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
    <div class="field">
      <label for="pw">Password</label>
      <input
        id="pw"
        name="pw"
        type="password"
        minlength="8"
        required
        [attr.autocomplete]="mode() === 'in' ? 'current-password' : 'new-password'"
        [(ngModel)]="password"
      />
    </div>
    @if (message()) {
      <div [class]="isError() ? 'err' : 'callout'" role="status">{{ message() }}</div>
    }
    <button class="btn primary" type="submit" [disabled]="busy()">
      {{ mode() === 'in' ? 'Sign in' : 'Create account' }}
    </button>
    <button class="btn ghost" type="button" (click)="toggle()">
      {{ mode() === 'in' ? 'New here? Create a login' : 'Have a login? Sign in' }}
    </button>
  </form>`,
})
export class Login implements OnInit {
  private readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  protected email = '';
  protected password = '';
  protected readonly mode = signal<'in' | 'up'>('in');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly isError = signal(false);
  private readonly route = inject(ActivatedRoute);

  ngOnInit(): void {
    if (this.route.snapshot.queryParamMap.get('reason') === 'idle' || this.store.signedOutIdle())
      this.message.set(
        `You were signed out after ${APP_CONFIG.idleSignOutMinutes} minutes without activity.`,
      );
  }

  protected toggle(): void {
    this.mode.update((m) => (m === 'in' ? 'up' : 'in'));
    this.message.set('');
  }

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.message.set('');
    try {
      if (this.mode() === 'in') {
        await this.store.signIn(this.email, this.password);
        await this.router.navigateByUrl('/');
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
      this.message.set(e instanceof Error ? e.message : 'Sign-in failed');
    } finally {
      this.busy.set(false);
    }
  }
}
