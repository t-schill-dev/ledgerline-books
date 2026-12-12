import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { Toast } from '../../shared/toast.service';

/** Settings → Claude help: off by default, with a monthly spending limit. */
@Component({
  selector: 'app-ai-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Claude help</h2>
    </div>
    <p class="sub" style="margin:0 0 12px">
      Claude can suggest a category for new transactions that your rules could not sort, and explain
      why. It never files anything: you accept or say no to each one. Only the date, amount, payee
      and bank description of the transactions you ask about are sent.
    </p>
    <form class="grid" style="gap:12px;max-width:420px" (ngSubmit)="save()">
      <label style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="enabled" [(ngModel)]="enabled" />
        <span>Let Claude suggest categories</span>
      </label>
      <div class="field">
        <label for="aiCap">Most to spend each month (dollars)</label>
        <input
          id="aiCap"
          name="cap"
          type="number"
          min="0"
          max="1000"
          step="1"
          [(ngModel)]="capDollars"
        />
        <p class="sub" style="margin:4px 0 0;font-size:12px">
          Sorting about 1,000 transactions costs roughly 10 to 20 cents. When the limit is reached
          Claude stops until next month.
        </p>
      </div>
      @if (usage()) {
        <p class="sub" style="margin:0">{{ usage() }}</p>
      }
      @if (error()) {
        <div class="err" role="alert">{{ error() }}</div>
      }
      <div><button class="btn primary" type="submit" [disabled]="busy()">Save</button></div>
    </form>`,
})
export class AiPanel {
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected enabled = false;
  protected capDollars = 5;
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly usage = signal('');

  constructor() {
    effect(() => {
      const s = this.store.aiSettings();
      this.enabled = s?.ai_enabled ?? false;
      this.capDollars = (s?.monthly_cap_cents ?? 500) / 100;
    });
    if (this.store.aiSettings()?.ai_enabled)
      this.store
        .aiUsage()
        .then((u) => {
          if (u.available)
            this.usage.set(
              `Used this month: $${((u.spent_cents ?? 0) / 100).toFixed(2)} of $${((u.cap_cents ?? 0) / 100).toFixed(2)}.`,
            );
          else this.usage.set('Claude help is not switched on for this site yet.');
        })
        .catch(() => this.usage.set(''));
  }

  protected async save(): Promise<void> {
    const dollars = Number(this.capDollars);
    if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1000)
      return this.error.set('Enter a limit from 0 to 1000 dollars');
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.saveAiSettings({
        ai_enabled: this.enabled,
        monthly_cap_cents: Math.round(dollars * 100),
      });
      this.toast.show(this.enabled ? 'Claude help is on' : 'Claude help is off');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save');
    } finally {
      this.busy.set(false);
    }
  }
}
