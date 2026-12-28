import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Icon } from '../layout/icon';
import { Modal } from './modal';

/**
 * A warning before something is deleted for good. Cancel is the first and default button.
 * With `ack` set, the delete button stays off until the box is ticked.
 */
@Component({
  selector: 'app-confirm-delete',
  imports: [Modal, FormsModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal [title]="title()" (closed)="cancelled.emit()">
    <div class="err" role="alert" data-testid="confirm-warning">
      <b>This cannot be undone.</b> {{ warning() }}
    </div>
    @if (ack()) {
      <label class="row" style="gap: 8px; align-items: flex-start">
        <input type="checkbox" data-testid="confirm-ack" [(ngModel)]="ticked" />
        <span>{{ ack() }}</span>
      </label>
    }
    <div class="row" style="justify-content: flex-end; gap: 8px">
      <button class="btn" type="button" data-testid="confirm-cancel" (click)="cancelled.emit()">
        <app-icon name="x" /> Cancel
      </button>
      <button
        class="btn primary"
        type="button"
        style="background: var(--expense); border-color: var(--expense); color: #fff"
        data-testid="confirm-yes"
        [disabled]="!!ack() && !ticked()"
        (click)="confirmed.emit()"
      >
        <app-icon name="trash" /> {{ action() }}
      </button>
    </div>
  </app-modal>`,
})
export class ConfirmDelete {
  readonly title = input.required<string>();
  readonly warning = input.required<string>();
  readonly action = input('Delete');
  /** A sentence to tick before deleting is allowed, or empty for none. */
  readonly ack = input('');
  readonly confirmed = output<void>();
  readonly cancelled = output<void>();
  protected readonly ticked = signal(false);
}
