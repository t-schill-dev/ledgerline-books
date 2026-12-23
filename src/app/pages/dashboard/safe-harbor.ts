import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { downloadCsv } from '../../core/csv-export';
import { longDate, money, money0 } from '../../core/format';
import { QUARTERLY_CSV_HEADER, quarterlyExportRows } from '../../core/tax';
import { TAX_DISCLAIMER, TaxPlan } from '../../core/tax-plan';
import { RecordTaxPaymentDialog } from './record-tax-payment-dialog';

/**
 * Safe harbor panel: how much to pay each quarter to avoid the underpayment penalty,
 * with the prior-year inputs, a plain-language reason, and (on Reports) the exports.
 */
@Component({
  selector: 'app-safe-harbor',
  imports: [RouterLink, RecordTaxPaymentDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="panel" id="safe-harbor">
      <div class="panel-h">
        <h2>Quarterly payments, {{ year() }}</h2>
        <span class="pill info">Estimate for your CPA to review</span>
      </div>
      <p class="sub" style="margin: 0 0 12px">
        The IRS charges a penalty if you pay too little during the year. You are in the clear if
        your payments add up to the <b>smaller</b> of these two:
      </p>
      <ul class="sh-list">
        <li>
          <b>{{ pct(plan().params().safeHarbor.currentPct) }}</b> of this year's tax. We project
          <b>{{ money0(plan().estimate().federalTotal) }}</b
          >, so that is <b>{{ money0(sh().currentYearTarget) }}</b
          >.
        </li>
        <li>
          <b>{{ pct(plan().params().safeHarbor.priorPct) }}</b> of last year's tax, or
          <b>{{ pct(plan().params().safeHarbor.priorPctHigh) }}</b> if last year's income (AGI) was
          over {{ money0(plan().params().safeHarbor.highAgi) }}.
          @if (sh().priorYearTarget !== null) {
            That is <b>{{ money0(sh().priorYearTarget!) }}</b
            >.
          } @else {
            Add last year's numbers below to see this one.
          }
        </li>
      </ul>

      <div class="sh-inputs">
        <div class="field">
          <label for="sh-tax">Last year's total tax</label>
          <input
            id="sh-tax"
            type="number"
            inputmode="decimal"
            min="0"
            step="1"
            placeholder="Form 1040, line 24"
            [value]="plan().inputs().priorYearTax ?? ''"
            (change)="setTax($any($event.target).value)"
          />
        </div>
        <div class="field">
          <label for="sh-agi">Last year's AGI</label>
          <input
            id="sh-agi"
            type="number"
            inputmode="decimal"
            min="0"
            step="1"
            placeholder="Form 1040, line 11"
            [value]="plan().inputs().priorYearAgi ?? ''"
            (change)="setAgi($any($event.target).value)"
          />
        </div>
      </div>
      <p class="sub" style="font-size: 12px; margin: 4px 0 12px">
        Both numbers are on last year's tax return. They stay on this device.
      </p>

      <div class="callout" role="status">
        @switch (sh().basis) {
          @case ('none_needed') {
            You expect to owe less than
            {{ money0(plan().params().safeHarbor.minOwed) }} in federal tax this year, so no
            estimated payments are needed.
          }
          @case ('prior_year') {
            <b
              >Pay {{ money0(sh().requiredAnnual) }} this year, about {{ money0(each()) }} each
              quarter.</b
            >
            That is {{ pct(sh().priorYearPct ?? 1) }} of last year's tax, and it is less than
            {{ pct(plan().params().safeHarbor.currentPct) }} of this year's projected tax. You will
            not owe a penalty even if you owe more when you file.
            @if (sh().assumedHighAgi) {
              Without last year's AGI we used the higher {{ pct(sh().priorYearPct ?? 1) }} to be
              safe.
            }
          }
          @default {
            <b
              >Pay {{ money0(sh().requiredAnnual) }} this year, about {{ money0(each()) }} each
              quarter.</b
            >
            That is {{ pct(plan().params().safeHarbor.currentPct) }} of this year's projected tax.
            @if (sh().priorYearTarget === null) {
              Add last year's tax above. It may let you pay less.
            } @else {
              It is less than what last year's tax would require.
            }
            If your profit grows, the number grows with it.
          }
        }
      </div>

      <p style="margin: 12px 0 0">
        <b>Paid so far {{ money(sh().paid) }}</b> of {{ money(sh().requiredAnnual) }}.
        @if (next(); as n) {
          Next payment: <b>Q{{ n.quarter }}, {{ money(n.remaining) }}</b> by
          {{ longDate(n.dueDate) }}.
        } @else if (sh().requiredAnnual > 0) {
          Every quarter is covered.
        }
      </p>
      <div class="tbl-wrap" style="margin-top: 8px">
        <table>
          <caption class="sr-only">
            Quarterly estimated tax payments for
            {{
              year()
            }}
          </caption>
          <thead>
            <tr>
              <th>Quarter</th>
              <th>Due</th>
              <th class="amt">To pay</th>
              <th class="amt">Paid</th>
              <th class="amt">Left</th>
              <th></th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            @for (q of sh().quarters; track q.quarter) {
              <tr>
                <td>Q{{ q.quarter }}</td>
                <td>{{ longDate(q.dueDate) }}</td>
                <td class="amt num">{{ money(q.amount) }}</td>
                <td class="amt num">{{ money(q.paid) }}</td>
                <td class="amt num">{{ money(q.remaining) }}</td>
                <td>
                  @switch (q.status) {
                    @case ('paid') {
                      <span class="pill ok">Paid</span>
                    }
                    @case ('late') {
                      <span class="pill warn">Past due</span>
                    }
                    @default {
                      <span class="pill neutral">Upcoming</span>
                    }
                  }
                </td>
                <td class="amt">
                  @if (q.remaining > 0) {
                    <button class="btn sm" type="button" (click)="recording.set(q)">
                      Record payment
                    </button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      @if (plan().payments().length) {
        <details style="margin-top: 10px">
          <summary>Payments counted ({{ plan().payments().length }})</summary>
          <ul class="sh-list" style="margin-top: 6px">
            @for (p of plan().payments(); track $index) {
              <li>{{ longDate(p.date) }}: {{ money(p.amount) }}</li>
            }
          </ul>
        </details>
      }
      <div class="row" style="margin-top: 10px">
        <button class="btn sm" type="button" (click)="recording.set({ quarter: 0, remaining: 0 })">
          Record a payment
        </button>
      </div>

      @if (plan().staleFigures()) {
        <div class="callout" style="margin-top: 10px; background: var(--warn-soft)">
          The IRS figures for {{ year() }} are not loaded yet, so these numbers use
          {{ plan().params().year }} figures, including the due dates. Check them with your CPA.
        </div>
      }
      <p class="sub" style="font-size: 12px; margin-top: 10px">
        We split the total into four equal payments, and count money you record as "Estimated tax
        payment" (federal and state together). A payment made after a due date counts toward the
        next quarter. If a due date lands on a weekend or holiday, you have until the next business
        day. {{ disclaimer }}
      </p>

      @if (exports()) {
        <div class="row" style="margin-top: 10px; gap: 8px; flex-wrap: wrap">
          <button class="btn" type="button" (click)="exportCsv()">Download CSV</button>
          <a class="btn" routerLink="/reports/estimated-tax" [queryParams]="{ year: year() }"
            >Printable view</a
          >
        </div>
      } @else {
        <div class="row" style="margin-top: 10px">
          <a class="btn sm" routerLink="/reports" fragment="quarterly"
            >Quarterly schedule and export</a
          >
        </div>
      }
    </div>
    @if (recording(); as r) {
      <app-record-tax-payment-dialog
        [label]="(r.quarter ? 'Q' + r.quarter + ' ' : '') + year()"
        [suggested]="r.remaining"
        (closed)="recording.set(null)"
      />
    }
  `,
  styles: `
    .sh-list {
      margin: 0 0 12px;
      padding-left: 18px;
      display: grid;
      gap: 6px;
      font-size: 13.5px;
    }
    .sh-inputs {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 12px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class SafeHarborPanel {
  readonly plan = input.required<TaxPlan>();
  readonly year = input.required<number>();
  /** Show the CSV and printable-view buttons (Reports) instead of a link to Reports (dashboard). */
  readonly exports = input(false);

  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly longDate = longDate;
  protected readonly disclaimer = TAX_DISCLAIMER;
  protected readonly sh = computed(() => this.plan().harbor());
  /** The quarter being paid; quarter 0 is a payment not tied to one. */
  protected readonly recording = signal<{ quarter: number; remaining: number } | null>(null);
  /** The first quarter with something left to pay. */
  protected readonly next = computed(() => this.sh().quarters.find((q) => q.remaining > 0) ?? null);
  protected readonly each = computed(() => this.sh().quarters[0]?.amount ?? 0);

  protected pct(n: number): string {
    return `${+(n * 100).toFixed(2)}%`;
  }

  private parse(raw: string): number | null {
    const n = Number(raw);
    return raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
  }

  protected setTax(raw: string): void {
    this.plan().setInputs({ ...this.plan().inputs(), priorYearTax: this.parse(raw) });
  }

  protected setAgi(raw: string): void {
    this.plan().setInputs({ ...this.plan().inputs(), priorYearAgi: this.parse(raw) });
  }

  protected exportCsv(): void {
    downloadCsv(
      `Estimated-tax-1040-ES-${this.year()}.csv`,
      QUARTERLY_CSV_HEADER,
      quarterlyExportRows(this.sh(), this.year()),
    );
  }
}
