import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { BooksStore } from '../core/books.store';

/** claude.ai sends the owner here to approve a connection. Needs their own sign-in. */
@Component({
  selector: 'app-connect-claude',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="panel auth">
    <div>
      <h1>Connect Claude</h1>
      <p class="sub">
        Claude (on claude.ai) is asking to connect to your books, <b>{{ businessName() }}</b
        >.
      </p>
    </div>
    @if (!request) {
      <div class="err" role="alert">
        This page opens from Claude. Start again by adding the connector in Claude.
      </div>
    } @else {
      <fieldset class="grid" style="gap: 10px; border: 0; padding: 0; margin: 0">
        <legend class="sub" style="margin-bottom: 6px">What may Claude do?</legend>
        <label style="display: flex; gap: 8px; align-items: flex-start">
          <input type="radio" name="scope" value="read" [(ngModel)]="scope" />
          <span><b>Read only.</b> See transactions, totals and what is waiting in Review.</span>
        </label>
        <label style="display: flex; gap: 8px; align-items: flex-start">
          <input type="radio" name="scope" value="read_write" [(ngModel)]="scope" />
          <span
            ><b>Read and suggest.</b> Also suggest categories and propose new transactions. These
            wait in Review and do nothing until you approve each one.</span
          >
        </label>
      </fieldset>
      <p class="sub" style="font-size: 12px; margin: 0">
        Claude can never post, change or delete anything on its own. You can remove this connection
        any time in Settings. It also stops by itself after 90 days.
      </p>
      @if (error()) {
        <div class="err" role="alert">{{ error() }}</div>
      }
      <div class="row">
        <button class="btn primary" type="button" [disabled]="busy()" (click)="decide(false)">
          Allow
        </button>
        <button class="btn" type="button" [disabled]="busy()" (click)="decide(true)">Cancel</button>
      </div>
    }
  </div>`,
})
export class ConnectClaude {
  private readonly store = inject(BooksStore);
  protected readonly request = inject(ActivatedRoute).snapshot.queryParamMap.get('request') ?? '';
  protected scope: 'read' | 'read_write' = 'read';
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected businessName(): string {
    return this.store.business()?.legal_name ?? 'your business';
  }

  protected async decide(deny: boolean): Promise<void> {
    const business = this.store.business();
    if (!business) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const { redirect } = await this.store.approveConnector(
        this.request,
        business.id,
        this.scope,
        deny,
      );
      const url = new URL(redirect);
      if (url.protocol !== 'https:') throw new Error('Unexpected address');
      window.location.assign(url.toString());
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not finish. Start again from Claude.');
      this.busy.set(false);
    }
  }
}
