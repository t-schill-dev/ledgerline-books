import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money, today } from '../../core/format';
import { createTaxPlan, TAX_DISCLAIMER } from '../../core/tax-plan';

/** A clean one-page 1040-ES style schedule for printing or saving as a PDF from the browser. */
@Component({
  selector: 'app-estimated-tax-sheet',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="row no-print" style="gap: 8px; margin-bottom: 14px; flex-wrap: wrap">
      <a class="btn" routerLink="/reports">Back to Reports</a>
      <button class="btn primary" type="button" (click)="print()">Print or save as PDF</button>
    </div>
    <article class="sheet">
      <h1>Estimated tax payments, {{ year }}</h1>
      <p class="sub">
        {{ store.business()?.legal_name }} · Federal Form 1040-ES style schedule · Prepared
        {{ longDate(todayIso) }}
      </p>
      <table>
        <thead>
          <tr>
            <th>Quarter</th>
            <th>Due date</th>
            <th class="amt">Amount due</th>
            <th class="amt">Paid to date</th>
            <th class="amt">Remaining</th>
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
            </tr>
          }
          <tr class="tot">
            <td colspan="2"><b>Total</b></td>
            <td class="amt num">
              <b>{{ money(sh().requiredAnnual) }}</b>
            </td>
            <td class="amt num">
              <b>{{ money(paidTotal()) }}</b>
            </td>
            <td class="amt num">
              <b>{{ money(remainingTotal()) }}</b>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        @switch (sh().basis) {
          @case ('none_needed') {
            Projected federal tax is under the minimum, so no payments are needed.
          }
          @case ('prior_year') {
            Target: {{ sh().priorYearPct! * 100 }}% of last year's tax ({{
              money(sh().priorYearTarget!)
            }}).
          }
          @default {
            Target: 90% of this year's projected federal tax ({{ money(sh().currentYearTarget) }}).
          }
        }
        Projected {{ year }} federal tax: {{ money(sh().currentYearTax) }}.
      </p>
      <p class="fine">
        {{ disclaimer }} Payments recorded as "Estimated tax payment" are counted; federal and state
        are not separated. A payment made after a due date counts toward the next quarter. Pay at
        irs.gov/payments or with Form 1040-ES vouchers.
      </p>
    </article>
  `,
  styles: `
    .sheet {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 24px;
      max-width: 780px;
    }
    .sheet h1 {
      margin: 0;
    }
    .sheet table {
      margin: 16px 0;
    }
    .sheet .tot td {
      border-top: 2px solid var(--fg);
    }
    .fine {
      font-size: 12px;
      color: var(--muted);
    }
    @media print {
      .sheet {
        border: 0;
        padding: 0;
        max-width: none;
        background: #fff;
        color: #000;
      }
      .sheet .sub,
      .fine {
        color: #333;
      }
    }
  `,
})
export class EstimatedTaxSheet {
  protected readonly store = inject(BooksStore);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly todayIso = today();
  protected readonly disclaimer = TAX_DISCLAIMER;
  protected readonly year =
    Number(inject(ActivatedRoute).snapshot.queryParamMap.get('year')) ||
    Number(today().slice(0, 4));
  private readonly plan = createTaxPlan(this.store, () => this.year);
  protected readonly sh = this.plan.harbor;
  protected readonly paidTotal = computed(() => this.sh().quarters.reduce((s, q) => s + q.paid, 0));
  protected readonly remainingTotal = computed(() =>
    this.sh().quarters.reduce((s, q) => s + q.remaining, 0),
  );

  protected print(): void {
    window.print();
  }
}
