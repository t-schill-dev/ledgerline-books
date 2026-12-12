import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { BooksStore } from '../../core/books.store';
import { dateTime } from '../../core/format';
import { Toast } from '../../shared/toast.service';

/** Settings → Claude connector: how to connect claude.ai, and the connections already approved. */
@Component({
  selector: 'app-connector-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Claude connector</h2>
    </div>
    <p class="sub" style="margin:0 0 12px">
      Lets you ask Claude on claude.ai about your books. Claude can read, and it can suggest
      categories or propose new transactions. Everything it proposes waits in Review until you
      approve it. It cannot post, edit or delete.
    </p>
    <ol class="sub" style="margin:0 0 12px;padding-left:20px;display:grid;gap:4px">
      <li>In claude.ai, open Settings, then Connectors, then Add custom connector.</li>
      <li>
        Paste this address: <code>{{ store.mcpUrl }}</code>
      </li>
      <li>
        Claude opens a page here to ask your permission. Choose what it may do and press Allow.
      </li>
    </ol>
    <div class="row" style="margin-bottom:12px">
      <button class="btn sm" type="button" (click)="copy()">Copy the address</button>
    </div>
    @for (t of active(); track t.id) {
      <div class="conn">
        <div class="row" style="justify-content:space-between">
          <span class="desc"
            >{{ t.client_name ?? 'Claude'
            }}<small
              >{{ t.scope === 'read_write' ? 'Read and suggest' : 'Read only' }} · connected
              {{ when(t.created_at) }} ·
              {{ t.last_used_at ? 'last used ' + when(t.last_used_at) : 'not used yet' }}</small
            ></span
          >
          <button class="btn ghost sm" type="button" (click)="revoke(t.id)">Disconnect</button>
        </div>
      </div>
    } @empty {
      <p class="sub">Nothing connected.</p>
    }`,
})
export class ConnectorPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly when = dateTime;
  protected readonly active = computed(() =>
    this.store
      .mcpTokens()
      .filter((t) => !t.revoked_at && t.expires_at > new Date().toISOString())
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
  );

  protected async copy(): Promise<void> {
    await navigator.clipboard?.writeText(this.store.mcpUrl);
    this.toast.show('Address copied');
  }

  protected async revoke(id: string): Promise<void> {
    if (!confirm('Disconnect this connection? It will stop being able to see your books.')) return;
    await this.store.revokeConnector(id);
    this.toast.show('Disconnected');
  }
}
