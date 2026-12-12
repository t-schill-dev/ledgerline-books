import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { APP_CONFIG } from '../../core/app-config';
import { BooksStore } from '../../core/books.store';
import { dateTime } from '../../core/format';
import { ClientError } from '../../core/models';

/** The newest errors, newest first, limited to what the panel shows. */
export function newestErrors(rows: ClientError[], limit: number): ClientError[] {
  return [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

/** Settings → Recent errors: problems the app hit in the browser, so the owner can pass them on. */
@Component({
  selector: 'app-recent-errors-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Recent errors</h2>
      @if (!store.isDemo) {
        <button class="btn sm" type="button" [disabled]="loading()" (click)="load()">
          {{ loading() ? 'Checking…' : 'Refresh' }}
        </button>
      }
    </div>
    @if (store.isDemo) {
      <p class="sub" style="margin: 0">
        Demo mode doesn't save errors. If something goes wrong, it is written to your browser's
        console only.
      </p>
    } @else if (failed()) {
      <p class="sub" style="margin: 0">
        The error list can't be read yet. It appears once the latest database update is applied.
      </p>
    } @else if (errors().length) {
      <p class="sub" style="margin: 0 0 10px">
        When something breaks, the app saves a short note here. It leaves out names, amounts and
        email addresses. If one repeats, send it to your developer.
      </p>
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>What happened</th>
              <th class="hide-sm">Page</th>
            </tr>
          </thead>
          <tbody>
            @for (e of errors(); track e.id) {
              <tr>
                <td class="num">{{ dateTime(e.created_at) }}</td>
                <td>{{ e.message }}</td>
                <td class="hide-sm">{{ e.route ?? '' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else if (loaded()) {
      <div class="empty">Nothing has gone wrong lately.</div>
    }`,
})
export class RecentErrorsPanel implements OnInit {
  protected readonly store = inject(BooksStore);
  protected readonly dateTime = dateTime;
  protected readonly errors = signal<ClientError[]>([]);
  protected readonly loading = signal(false);
  protected readonly loaded = signal(false);
  protected readonly failed = signal(false);

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    if (this.store.isDemo) return;
    this.loading.set(true);
    try {
      const rows = await this.store.backend.select('client_errors');
      this.errors.set(newestErrors(rows, APP_CONFIG.recentErrorsShown));
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    } finally {
      this.loaded.set(true);
      this.loading.set(false);
    }
  }
}
