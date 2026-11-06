import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Page title row: heading, optional subtitle, and projected action buttons. */
@Component({
  selector: 'app-page-head',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="topbar">
    <div>
      <h1>{{ title() }}</h1>
      @if (sub()) {
        <p class="sub">{{ sub() }}</p>
      }
    </div>
    <div class="row"><ng-content /></div>
  </div>`,
})
export class PageHead {
  readonly title = input.required<string>();
  readonly sub = input<string>('');
}
