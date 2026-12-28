import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { DE_MINIMIS, depreciationForYear, depreciationSchedule } from '../../core/depreciation';
import { money, money0, shortDate, today } from '../../core/format';
import { FixedAsset } from '../../core/models';
import { Toast } from '../../shared/toast.service';

interface Draft {
  name: string;
  date_acquired: string;
  cost: number | null;
  placed_in_service: string;
  fmv: number | null;
  use: number;
  method: 'macrs5' | 'section179';
  notes: string;
}

const blank = (): Draft => ({
  name: '',
  date_acquired: today(),
  cost: null,
  placed_in_service: today(),
  fmv: null,
  use: 100,
  method: 'macrs5',
  notes: '',
});

/**
 * Equipment that is depreciated over several years (a computer, a camera). The year's amount feeds
 * Schedule C line 13 and the tax estimate. A purchase linked to an asset is not also deducted as
 * a normal expense.
 */
@Component({
  selector: 'app-fixed-assets-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="panel">
    <div class="panel-h">
      <h2>Fixed assets and depreciation</h2>
      <span class="pill neutral">Schedule C line 13</span>
    </div>
    <p class="sub" style="margin-top: 0">
      Equipment you keep for more than a year is deducted a little each year, not all at once. A
      five-year asset takes 20%, 32%, 19.2%, 11.52%, 11.52% and 5.76% of its cost (half-year rule).
      Items of {{ money0(deMinimis) }} or less can usually be deducted right away as a normal
      expense instead. Your CPA decides which way to go.
    </p>
    @if (rows().length) {
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Asset</th>
              <th>In service</th>
              <th class="amt">Cost</th>
              <th class="amt">Depreciable</th>
              <th class="amt">{{ year() }}</th>
              <th class="amt">Earlier years</th>
              <th class="amt">Left after</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            @for (r of rows(); track r.asset.id) {
              <tr [attr.data-testid]="'asset-' + r.asset.name">
                <td>
                  {{ r.asset.name }}
                  <small class="sub" style="display: block">
                    {{ r.asset.method === 'section179' ? 'Section 179' : '5-year' }},
                    {{ r.asset.business_use_pct }}% business
                  </small>
                </td>
                <td>{{ shortDate(r.asset.placed_in_service) }}</td>
                <td class="amt num">{{ money(r.asset.cost) }}</td>
                <td class="amt num">{{ money(r.basis) }}</td>
                <td class="amt num">{{ money(r.amount) }}</td>
                <td class="amt num">{{ money(r.before) }}</td>
                <td class="amt num">{{ money(r.remaining) }}</td>
                <td class="amt">
                  <button class="btn ghost sm" type="button" (click)="edit(r.asset)">Edit</button>
                  <button
                    class="btn ghost sm"
                    type="button"
                    [attr.aria-label]="'Remove ' + r.asset.name"
                    (click)="remove(r.asset)"
                  >
                    {{ confirming() === r.asset.id ? 'Sure?' : 'Remove' }}
                  </button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <div style="margin-top: 8px">
        <span class="sub">Depreciation for {{ year() }}</span>
        <b class="num" data-testid="dep-total" style="margin-left: 8px">{{
          money(totals().total)
        }}</b>
      </div>
    } @else {
      <p class="sub">
        No depreciation in {{ year() }}.
        @if (!store.fixedAssets().length) {
          Add equipment below, or use "Make this a fixed asset" in a purchase's detail.
        }
      </p>
    }

    <h3 style="margin: 14px 0 6px">{{ editing() ? 'Edit asset' : 'Add an asset' }}</h3>
    <div class="map-grid">
      <div class="field">
        <label for="faName">Name</label>
        <input id="faName" [(ngModel)]="d.name" placeholder="Laptop" />
      </div>
      <div class="field">
        <label for="faCost">Cost</label>
        <input id="faCost" type="number" min="0" step="0.01" [(ngModel)]="d.cost" />
      </div>
      <div class="field">
        <label for="faAcq">Date bought</label>
        <input id="faAcq" type="date" [(ngModel)]="d.date_acquired" />
      </div>
      <div class="field">
        <label for="faSvc">Date placed in business use</label>
        <input id="faSvc" type="date" [(ngModel)]="d.placed_in_service" />
      </div>
      <div class="field">
        <label for="faFmv">Value on that date (only if bought personally earlier)</label>
        <input id="faFmv" type="number" min="0" step="0.01" [(ngModel)]="d.fmv" />
      </div>
      <div class="field">
        <label for="faUse">Business use %</label>
        <input id="faUse" type="number" min="0" max="100" step="1" [(ngModel)]="d.use" />
      </div>
      <div class="field">
        <label for="faMethod">Method</label>
        <select id="faMethod" [(ngModel)]="d.method">
          <option value="macrs5">5-year, spread over six tax years</option>
          <option value="section179">Section 179, all in the first year</option>
        </select>
      </div>
      <div class="field">
        <label for="faNotes">Notes</label>
        <input id="faNotes" [(ngModel)]="d.notes" placeholder="Receipt, serial number" />
      </div>
    </div>
    @if (preview().length) {
      <p class="sub" style="font-size: 13px" data-testid="fa-preview">
        Schedule:
        @for (p of preview(); track p.year) {
          {{ p.year }} {{ money(p.amount) }}{{ $last ? '' : ' · ' }}
        }
      </p>
    }
    @if (d.cost !== null && d.cost > 0 && d.cost <= deMinimis && !editing()) {
      <div class="callout" style="margin-top: 6px">
        At {{ money(d.cost) }}, this may qualify for the de minimis rule: deduct it as a normal
        expense instead and skip depreciation. Ask your CPA.
      </div>
    }
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content: flex-end">
      @if (editing()) {
        <button class="btn" type="button" (click)="reset()">Cancel</button>
      }
      <button class="btn primary" type="button" [disabled]="busy()" (click)="save()">
        {{ editing() ? 'Save asset' : 'Add asset' }}
      </button>
    </div>
    <p class="sub" style="font-size: 12px; margin-top: 8px">
      A worksheet for your CPA, not Form 4562. It does not handle the mid-quarter rule or assets
      that are sold. An item bought personally and moved into the business is limited to the lower
      of its cost and its value that day.
    </p>
  </div>`,
})
export class FixedAssetsPanel {
  readonly year = input.required<number>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly shortDate = shortDate;
  protected readonly deMinimis = DE_MINIMIS;
  protected d: Draft = blank();
  protected readonly editing = signal<string | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly confirming = signal<string | null>(null);

  protected readonly totals = computed(() =>
    depreciationForYear(this.store.fixedAssets(), this.year()),
  );
  protected readonly rows = computed(() => this.totals().rows);

  /** The schedule for what is typed in the form, so the numbers can be checked before saving. */
  protected preview() {
    const cost = Number(this.d.cost);
    if (!(cost > 0) || !this.d.placed_in_service) return [];
    return depreciationSchedule({
      cost,
      fmv_at_service:
        this.d.fmv == null || this.d.fmv === ('' as never) ? null : Number(this.d.fmv),
      business_use_pct: Number(this.d.use),
      placed_in_service: this.d.placed_in_service,
      method: this.d.method,
    }).filter((p) => p.amount > 0);
  }

  protected edit(a: FixedAsset): void {
    this.editing.set(a.id);
    this.error.set('');
    this.d = {
      name: a.name,
      date_acquired: a.date_acquired,
      cost: a.cost,
      placed_in_service: a.placed_in_service,
      fmv: a.fmv_at_service,
      use: a.business_use_pct,
      method: a.method,
      notes: a.notes ?? '',
    };
  }

  protected reset(): void {
    this.editing.set(null);
    this.error.set('');
    this.d = blank();
  }

  protected async remove(a: FixedAsset): Promise<void> {
    if (this.confirming() !== a.id) {
      this.confirming.set(a.id);
      return;
    }
    this.confirming.set(null);
    try {
      await this.store.deleteFixedAsset(a.id);
      this.toast.show('Asset removed');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not remove the asset');
    }
  }

  protected async save(): Promise<void> {
    const d = this.d;
    const cost = Number(d.cost);
    const fmv = d.fmv == null || d.fmv === ('' as never) ? null : Number(d.fmv);
    const use = Number(d.use);
    if (!d.name.trim()) return this.error.set('Give the asset a name.');
    if (!(cost > 0)) return this.error.set('Enter the cost.');
    if (!d.date_acquired || !d.placed_in_service) return this.error.set('Enter both dates.');
    if (fmv !== null && !(fmv >= 0)) return this.error.set('The value must be zero or more.');
    if (!(use >= 0 && use <= 100)) return this.error.set('Business use is between 0 and 100.');
    if (d.placed_in_service < d.date_acquired && fmv === null)
      return this.error.set('It cannot go into business use before it was bought.');
    const patch = {
      name: d.name.trim(),
      date_acquired: d.date_acquired,
      cost,
      placed_in_service: d.placed_in_service,
      fmv_at_service: fmv,
      business_use_pct: use,
      method: d.method,
      notes: d.notes.trim() || null,
    };
    this.busy.set(true);
    this.error.set('');
    try {
      const id = this.editing();
      if (id) await this.store.updateFixedAsset(id, patch);
      else await this.store.addFixedAsset(patch);
      this.toast.show(id ? 'Asset saved' : 'Asset added');
      this.reset();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the asset');
    } finally {
      this.busy.set(false);
    }
  }
}
