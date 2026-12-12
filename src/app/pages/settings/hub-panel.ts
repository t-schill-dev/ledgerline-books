import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { BooksStore } from '../../core/books.store';
import { dateTime } from '../../core/format';
import { Toast } from '../../shared/toast.service';

/** Settings → TRTS hub: a read-only token the hub uses to read these books over the API. */
@Component({
  selector: 'app-hub-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>TRTS hub access</h2>
    </div>
    <p class="sub" style="margin:0 0 12px">
      Lets the TRTS hub read your books over the API with a token. It can read summaries,
      transactions, accounts and categories. It cannot add, change or delete anything. The token
      lasts a year, and you can turn it off at any time under Claude connector.
    </p>
    <p class="sub" style="margin:0 0 12px">
      Address: <code>{{ store.hubApiUrl }}</code> with the header
      <code>Authorization: Bearer your-token</code>. Paths: <code>/summary</code>,
      <code>/transactions</code>, <code>/review-queue</code>, <code>/accounts</code>,
      <code>/categories</code>.
    </p>
    @if (token()) {
      <div class="callout" role="status" style="margin-bottom:12px">
        <strong>Copy this token now. It is shown only once.</strong>
        <p style="margin:6px 0;overflow-wrap:anywhere">
          <code>{{ token() }}</code>
        </p>
        <button class="btn sm" type="button" (click)="copy()">Copy the token</button>
      </div>
    }
    <div class="row" style="margin-bottom:12px">
      <button class="btn sm" type="button" [disabled]="busy()" (click)="create()">
        {{ busy() ? 'Creating…' : 'Create a hub token' }}
      </button>
    </div>
    @for (t of active(); track t.id) {
      <div class="conn">
        <span class="desc"
          >Hub token<small
            >made {{ when(t.created_at) }} ·
            {{ t.last_used_at ? 'last used ' + when(t.last_used_at) : 'not used yet' }}</small
          ></span
        >
      </div>
    } @empty {
      <p class="sub">No hub token yet.</p>
    }`,
})
export class HubPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly when = dateTime;
  protected readonly token = signal('');
  protected readonly busy = signal(false);
  protected readonly active = computed(() =>
    this.store
      .mcpTokens()
      .filter(
        (t) =>
          t.client_name === 'TRTS Hub' && !t.revoked_at && t.expires_at > new Date().toISOString(),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
  );

  protected async create(): Promise<void> {
    this.busy.set(true);
    try {
      this.token.set((await this.store.createHubToken()).token);
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not create the token');
    } finally {
      this.busy.set(false);
    }
  }

  protected async copy(): Promise<void> {
    await navigator.clipboard?.writeText(this.token());
    this.toast.show('Token copied');
  }
}
