import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MfaEnrollment } from '../../core/backend';
import { BooksStore } from '../../core/books.store';
import {
  downloadText,
  friendlyCodeError,
  isTotpCode,
  recoveryCodesText,
  spacedSecret,
  totpDigits,
} from '../../core/two-factor';
import { Toast } from '../../shared/toast.service';

type Stage = 'idle' | 'scan' | 'codes';

/** Settings → Two-step sign-in: authenticator app, recovery codes. */
@Component({
  selector: 'app-two-factor-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  styles: `
    .qr {
      width: 184px;
      height: 184px;
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 8px;
    }
    .key {
      font-family: var(--f-num);
      font-size: 14px;
      letter-spacing: 0.04em;
      word-break: break-all;
      background: var(--surface-2);
      border-radius: 8px;
      padding: 8px 10px;
    }
    .codes {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
      gap: 8px;
      margin: 0;
      padding: 14px;
      list-style: none;
      background: var(--surface-2);
      border-radius: 10px;
      font-family: var(--f-num);
      font-size: 15px;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
  `,
  template: `<div class="panel-h">
      <h2>Two-step sign-in</h2>
      @if (!store.isDemo && !loading()) {
        <span
          class="pill"
          [class.ok]="store.mfa().enrolled"
          [class.neutral]="!store.mfa().enrolled"
        >
          {{ store.mfa().enrolled ? 'On' : 'Off' }}
        </span>
      }
    </div>
    @if (store.isDemo) {
      <p class="sub" style="margin:0">
        Two-step sign-in is not available in demo mode. Demo mode has no login, so there is nothing
        to protect with a code. Real books ask for a code from an authenticator app after the
        password.
      </p>
    } @else if (loading()) {
      <p class="sub" style="margin:0">Checking…</p>
    } @else {
      @if (store.mfaTurnedOffByRecovery() && stage() === 'idle' && !store.mfa().enrolled) {
        <div class="callout" role="status" style="margin-bottom:12px">
          You got in with a recovery code, so your authenticator app is now turned off and your old
          codes are gone. Set it up again now to keep your books safe.
        </div>
      }
      @switch (stage()) {
        @case ('scan') {
          <div class="grid" style="gap:14px;max-width:520px">
            <p class="sub" style="margin:0">
              1. Open an authenticator app (like Google Authenticator, 1Password or Authy). 2. Scan
              this picture, or type the key. 3. Enter the 6-digit code it shows.
            </p>
            @if (setup(); as s) {
              <div class="row" style="align-items:flex-start;gap:16px">
                <img class="qr" [src]="s.qrImage" alt="QR code for your authenticator app" />
                <div class="grid" style="gap:6px;flex:1;min-width:200px">
                  <span class="sub" style="font-size:12px">Can’t scan? Type this key instead:</span>
                  <div class="key" aria-label="Setup key">{{ spaced(s.secret) }}</div>
                </div>
              </div>
            }
            <form class="grid" style="gap:10px" (ngSubmit)="confirm()">
              <div class="field" style="max-width:220px">
                <label for="tfCode">6-digit code</label>
                <input
                  id="tfCode"
                  name="code"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  maxlength="7"
                  placeholder="123456"
                  [(ngModel)]="code"
                />
              </div>
              @if (error()) {
                <div class="err" role="alert">{{ error() }}</div>
              }
              <div class="row">
                <button class="btn primary" type="submit" [disabled]="busy()">Turn on</button>
                <button class="btn ghost" type="button" (click)="cancel()" [disabled]="busy()">
                  Cancel
                </button>
              </div>
            </form>
          </div>
        }
        @case ('codes') {
          <div class="grid" style="gap:12px;max-width:560px">
            <div class="callout" role="status">
              Two-step sign-in is on. Save these 8 recovery codes now. This is the only time you
              will see them.
            </div>
            <ul class="codes" aria-label="Recovery codes">
              @for (c of codes(); track c) {
                <li>{{ c }}</li>
              }
            </ul>
            <p class="sub" style="margin:0;font-size:12px">
              If you lose your phone, enter one of these codes on the sign-in page. Each works one
              time. Using one turns off your authenticator, and you set it up again afterwards. Keep
              them in a password manager or print them. Anyone with your password and a code can get
              in.
            </p>
            <div class="row">
              <button class="btn" type="button" (click)="copyCodes()">Copy</button>
              <button class="btn" type="button" (click)="downloadCodes()">Download</button>
            </div>
            <label class="row" style="gap:6px">
              <input type="checkbox" name="saved" [(ngModel)]="savedConfirm" />
              I saved my recovery codes
            </label>
            <div>
              <button class="btn primary" type="button" [disabled]="!savedConfirm" (click)="done()">
                Done
              </button>
            </div>
          </div>
        }
        @default {
          @if (store.mfa().enrolled) {
            <p class="sub" style="margin:0 0 12px">
              Signing in asks for a code from your authenticator app after your password.
              @if (left() !== null) {
                You have <b>{{ left() }}</b> unused recovery {{ left() === 1 ? 'code' : 'codes' }}.
              }
            </p>
            @if (left() !== null && left()! <= 2) {
              <div class="callout" style="margin-bottom:12px">
                You are running low on recovery codes. Make new ones and save them.
              </div>
            }
            @if (error()) {
              <div class="err" role="alert" style="margin-bottom:12px">{{ error() }}</div>
            }
            <div class="row">
              <button class="btn" type="button" (click)="regenerate()" [disabled]="busy()">
                Make new recovery codes
              </button>
              <button class="btn" type="button" (click)="turnOff()" [disabled]="busy()">
                Turn off
              </button>
            </div>
          } @else {
            <p class="sub" style="margin:0 0 12px">
              Add a second step to signing in. After your password, you enter a 6-digit code from an
              app on your phone. Someone who learns your password still can’t get into your books.
            </p>
            @if (error()) {
              <div class="err" role="alert" style="margin-bottom:12px">{{ error() }}</div>
            }
            <div>
              <button class="btn primary" type="button" (click)="start()" [disabled]="busy()">
                Set up an authenticator app
              </button>
            </div>
          }
        }
      }
    }`,
})
export class TwoFactorPanel implements OnInit {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly loading = signal(true);
  protected readonly stage = signal<Stage>('idle');
  protected readonly setup = signal<MfaEnrollment | null>(null);
  protected readonly codes = signal<string[]>([]);
  protected readonly left = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly spaced = spacedSecret;
  protected code = '';
  protected savedConfirm = false;

  async ngOnInit(): Promise<void> {
    if (!this.store.isDemo) await this.refresh();
    this.loading.set(false);
  }

  private async refresh(): Promise<void> {
    try {
      this.store.mfa.set(await this.store.backend.mfaState());
      this.left.set(
        this.store.mfa().enrolled ? await this.store.backend.recoveryCodesLeft() : null,
      );
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not check two-step sign-in');
    }
  }

  protected async start(): Promise<void> {
    await this.guarded(async () => {
      this.setup.set(await this.store.backend.mfaEnroll());
      this.code = '';
      this.stage.set('scan');
    });
  }

  protected async cancel(): Promise<void> {
    const s = this.setup();
    this.stage.set('idle');
    this.setup.set(null);
    this.error.set('');
    if (s) await this.store.backend.mfaCancelEnroll(s.factorId).catch(() => undefined);
  }

  protected async confirm(): Promise<void> {
    const s = this.setup();
    if (!s) return;
    if (!isTotpCode(this.code)) return this.error.set('Enter the 6 digits from your app.');
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.backend.mfaConfirmEnroll(s.factorId, totpDigits(this.code));
      this.codes.set(await this.store.backend.newRecoveryCodes());
      this.setup.set(null);
      this.savedConfirm = false;
      this.store.mfaTurnedOffByRecovery.set(false);
      await this.refresh();
      this.stage.set('codes');
    } catch (e) {
      this.error.set(friendlyCodeError(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async regenerate(): Promise<void> {
    if (!confirm('Make 8 new recovery codes? Your old codes stop working.')) return;
    await this.guarded(async () => {
      this.codes.set(await this.store.backend.newRecoveryCodes());
      this.savedConfirm = false;
      this.stage.set('codes');
      await this.refresh();
    });
  }

  protected async turnOff(): Promise<void> {
    const id = this.store.mfa().factorId;
    if (!id) return;
    const msg =
      'Turn off two-step sign-in? Your password alone will open your books, and your recovery codes will be deleted.';
    if (!confirm(msg)) return;
    await this.guarded(async () => {
      await this.store.backend.mfaDisable(id);
      await this.refresh();
      this.toast.show('Two-step sign-in is off');
    });
  }

  protected done(): void {
    this.codes.set([]);
    this.stage.set('idle');
  }

  protected async copyCodes(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.codes().join('\n'));
      this.toast.show('Codes copied');
    } catch {
      this.toast.show('Could not copy. Use Download instead.');
    }
  }

  protected downloadCodes(): void {
    downloadText(
      'ledgerline-recovery-codes.txt',
      recoveryCodesText(this.codes(), 'Ledgerline Books', this.store.user()?.email ?? null),
    );
  }

  private async guarded(work: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await work();
    } catch (e) {
      this.error.set(friendlyCodeError(e));
    } finally {
      this.busy.set(false);
    }
  }
}
