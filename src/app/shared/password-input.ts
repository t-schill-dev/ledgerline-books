import { ChangeDetectionStrategy, Component, input, model, signal } from '@angular/core';
import { Icon } from '../layout/icon';

/** A password field with a button that shows or hides what was typed. */
@Component({
  selector: 'app-password-input',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="pw-wrap">
    <input
      [id]="inputId()"
      [name]="name()"
      [type]="shown() ? 'text' : 'password'"
      [attr.autocomplete]="autocomplete()"
      [attr.minlength]="minLength()"
      [required]="required()"
      autocapitalize="none"
      autocorrect="off"
      spellcheck="false"
      [value]="value()"
      (input)="value.set($any($event.target).value)"
    />
    <button
      type="button"
      class="pw-eye"
      [attr.aria-label]="shown() ? 'Hide password' : 'Show password'"
      [attr.aria-pressed]="shown()"
      (click)="shown.set(!shown())"
    >
      <app-icon [name]="shown() ? 'eye-off' : 'eye'" />
    </button>
  </div>`,
})
export class PasswordInput {
  readonly inputId = input.required<string>();
  readonly name = input('');
  readonly autocomplete = input('current-password');
  readonly minLength = input<number | null>(null);
  readonly required = input(false);
  readonly value = model('');
  protected readonly shown = signal(false);
}
