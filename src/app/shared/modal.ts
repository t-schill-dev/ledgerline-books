import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** Centered dialog over a dimmed page. Escape or a click on the backdrop closes it. */
@Component({
  selector: 'app-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closed.emit()' },
  template: `<div class="modal-bg" (click)="closed.emit()">
    <div
      class="modal"
      [class.wide]="wide()"
      role="dialog"
      [attr.aria-label]="title()"
      (click)="$event.stopPropagation()"
    >
      <div>
        <h1 style="font-size:22px">{{ title() }}</h1>
        @if (sub()) {
          <p class="sub">{{ sub() }}</p>
        }
      </div>
      <ng-content />
    </div>
  </div>`,
})
export class Modal {
  readonly title = input.required<string>();
  readonly sub = input('');
  readonly wide = input(false);
  readonly closed = output<void>();
}
