import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '../layout/icon';
import { PageHead } from '../layout/page-head';

/** Phone-only menu for the pages that don't fit in the bottom tab bar. */
@Component({
  selector: 'app-more',
  imports: [RouterLink, Icon, PageHead],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-page-head title="More" />
    <div class="grid" style="gap:10px">
      @for (p of pages; track p.path) {
        <a
          class="panel acct-card row"
          [routerLink]="'/' + p.path"
          style="display:flex;text-decoration:none;color:inherit"
        >
          <app-icon [name]="p.icon" /><span class="desc">{{ p.label }}</span>
        </a>
      }
    </div>`,
})
export class More {
  protected readonly pages = [
    { path: 'income', label: 'Income', icon: 'income' },
    { path: 'import', label: 'Import your data', icon: 'files' },
    { path: 'files', label: 'Files', icon: 'files' },
    { path: 'settings', label: 'Settings', icon: 'settings' },
  ];
}
