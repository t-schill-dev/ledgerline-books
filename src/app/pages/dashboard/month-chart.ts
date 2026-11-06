import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { money0 } from '../../core/format';

const NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Paired monthly bars for income and expenses, drawn as inline SVG. */
@Component({
  selector: 'app-month-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg
    [attr.viewBox]="'0 0 ' + W + ' ' + H"
    width="100%"
    role="img"
    [attr.aria-label]="label()"
  >
    @for (g of grid(); track g.v) {
      <line [attr.x1]="L" [attr.x2]="W - 4" [attr.y1]="g.y" [attr.y2]="g.y" stroke="var(--line)" />
      <text [attr.x]="L - 6" [attr.y]="g.y + 4" text-anchor="end">{{ g.text }}</text>
    }
    @for (b of bars(); track b.name) {
      <rect
        [attr.x]="b.x"
        [attr.y]="b.yi"
        [attr.width]="b.w"
        [attr.height]="b.hi"
        rx="2"
        fill="var(--income)"
      >
        <title>{{ b.name }}: {{ b.ti }} income</title>
      </rect>
      <rect
        [attr.x]="b.x + b.w + 2"
        [attr.y]="b.ye"
        [attr.width]="b.w"
        [attr.height]="b.he"
        rx="2"
        fill="var(--expense)"
      >
        <title>{{ b.name }}: {{ b.te }} expenses</title>
      </rect>
      <text [attr.x]="b.x + b.w + 1" [attr.y]="H - 8" text-anchor="middle">{{ b.name }}</text>
    }
  </svg>`,
})
export class MonthChart {
  readonly months = input.required<{ income: number; expenses: number }[]>();
  protected readonly W = 640;
  protected readonly H = 290;
  protected readonly L = 48;
  private readonly B = 26;
  private readonly T = 10;

  /** Top of the scale: four even gridlines at a round step ($500, $1k, $2.5k, $5k...). */
  private readonly max = computed(() => {
    const top = Math.max(0, ...this.months().map((m) => Math.max(m.income, m.expenses)));
    const steps = [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000, 250000];
    const step = steps.find((s) => s * 4 >= top) ?? Math.ceil(top / 4 / 100000) * 100000;
    return step * 4;
  });
  private y(v: number): number {
    return this.H - this.B - (v / this.max()) * (this.H - this.B - this.T);
  }
  protected readonly grid = computed(() =>
    [0, 1, 2, 3, 4].map((i) => {
      const v = (this.max() / 4) * i;
      return { v, y: this.y(v), text: v ? `$${+(v / 1000).toFixed(1)}k` : '$0' };
    }),
  );
  protected readonly bars = computed(() => {
    const ms = this.months();
    const bw = (this.W - this.L - 8) / Math.max(ms.length, 1);
    return ms.map((m, i) => {
      const x = this.L + i * bw + bw * 0.18;
      const w = bw * 0.3;
      const yi = this.y(m.income);
      const ye = this.y(m.expenses);
      return {
        name: NAMES[i],
        x,
        w,
        yi,
        ye,
        hi: this.H - this.B - yi,
        he: this.H - this.B - ye,
        ti: money0(m.income),
        te: money0(m.expenses),
      };
    });
  });
  protected readonly label = computed(
    () =>
      `Monthly income and expenses, ${NAMES[0]} to ${NAMES[this.months().length - 1] ?? NAMES[0]}`,
  );
}
