import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { PageHead } from '../layout/page-head';

/** Stand-in for pages that arrive in later feature branches. */
@Component({
  selector: 'app-placeholder',
  imports: [PageHead],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-page-head [title]="title" />
    <div class="panel empty">This page is part of an upcoming feature.</div>`,
})
export class Placeholder {
  protected readonly title = inject(ActivatedRoute).snapshot.data['title'] as string;
}
