import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { BooksStore } from '../core/books.store';
import { downloadStored, sizeLabel } from '../core/file-io';
import { allFolders, KIND_LABEL } from '../core/filing';
import { longDate, money } from '../core/format';
import { Icon } from '../layout/icon';
import { ConfirmDelete } from './confirm-delete';
import { Toast } from './toast.service';

/** Side panel for one filed document: preview, details, move, rename, download. */
@Component({
  selector: 'app-file-drawer',
  imports: [FormsModule, Icon, ConfirmDelete],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closed.emit()' },
  template: `@if (file(); as f) {
    <div class="drawer-bg" (click)="closed.emit()"></div>
    <aside class="drawer" role="dialog" aria-label="File detail">
      <div class="row" style="justify-content:space-between">
        <span class="pill neutral">{{ kindLabel[f.kind] }}</span>
        <button class="btn sm" type="button" (click)="closed.emit()">Close</button>
      </div>
      <div>
        <div class="desc" style="font-size:16px;word-break:break-all">{{ f.file_name }}</div>
        <div class="sub" style="font-size:12px">
          {{ f.folder_path.split('/').join(' / ') }} · {{ size(f.size_bytes) }}
        </div>
      </div>
      @if (isImage() && url()) {
        <img
          [src]="url()"
          [alt]="f.file_name"
          style="border-radius:10px;border:1px solid var(--line);max-width:100%"
        />
      } @else if (isPdf() && safeUrl()) {
        <iframe
          [src]="safeUrl()"
          title="Preview"
          style="width:100%;height:420px;border:1px solid var(--line);border-radius:10px"
        ></iframe>
      } @else {
        <div class="receipt">
          <b>{{ (f.vendor_name || 'Document').toUpperCase() }}</b>
          @if (f.doc_date) {
            <span>{{ f.doc_date }}</span>
          }
          @if (f.archived_at) {
            <span style="color:var(--faint)"
              >Archived on {{ longDate(f.archived_at.slice(0, 10)) }}. The file is in the backup you
              downloaded. Ledgerline keeps the details and the link to the transaction.</span
            >
          } @else {
            <span style="color:var(--faint)"
              >No preview for this file type. Download to open it.</span
            >
          }
        </div>
      }
      <div class="field">
        <label for="fName">File name</label>
        <input id="fName" [ngModel]="f.file_name" (change)="rename($any($event.target).value)" />
      </div>
      <div class="field">
        <label for="fFolder">Folder</label>
        <select id="fFolder" [ngModel]="f.folder_path" (ngModelChange)="move($event)">
          @for (p of folders(); track p) {
            <option [value]="p">{{ p.split('/').join(' / ') }}</option>
          }
        </select>
      </div>
      <dl class="kv">
        <dt>Vendor</dt>
        <dd style="font-family:var(--f-body)">{{ f.vendor_name || '—' }}</dd>
        @if (f.doc_date) {
          <dt>Date</dt>
          <dd>{{ longDate(f.doc_date) }}</dd>
        }
        @if (f.amount != null) {
          <dt>Amount</dt>
          <dd>{{ money(f.amount) }}</dd>
        }
        <dt>Original name</dt>
        <dd style="font-family:var(--f-body);word-break:break-all">
          {{ f.original_name || f.file_name }}
        </dd>
        @if (f.retain_until) {
          <dt>Keep until</dt>
          <dd>{{ longDate(f.retain_until) }}</dd>
        }
      </dl>
      @if (txn(); as t) {
        <div class="callout">
          Linked to <b>{{ t.payee_name || t.description_raw }}</b
          >, {{ longDate(t.txn_date) }}, {{ money(t.amount) }}.
          <button class="btn ghost sm" type="button" (click)="openTxn.emit(t.id)">
            Open transaction
          </button>
        </div>
      }
      <div class="row">
        @if (!f.archived_at) {
          <button class="btn primary" type="button" (click)="download()">
            <app-icon name="download" /> Download
          </button>
        }
        @if (url()) {
          <a class="btn" [href]="url()" target="_blank" rel="noopener">Open in new tab</a>
        }
        <button
          class="btn"
          type="button"
          style="margin-left:auto;color:var(--expense)"
          data-testid="drawer-delete"
          (click)="deleting.set(true)"
        >
          <app-icon name="trash" /> Delete
        </button>
      </div>
    </aside>
    @if (deleting()) {
      <app-confirm-delete
        title="Delete this file?"
        [warning]="
          (file()?.file_name ?? 'This file') +
          ' will be removed from Ledgerline, together with its link to the transaction. Download it first if you want a copy.'
        "
        (confirmed)="remove()"
        (cancelled)="deleting.set(false)"
      />
    }
  }`,
})
export class FileDrawer implements OnDestroy {
  readonly fileId = input.required<string>();
  readonly closed = output<void>();
  readonly openTxn = output<string>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly size = sizeLabel;
  protected readonly kindLabel = KIND_LABEL;

  protected readonly file = computed(() => this.store.files().find((f) => f.id === this.fileId()));
  protected readonly folders = computed(() => {
    const list = allFolders(this.store.categories());
    const cur = this.file()?.folder_path;
    return cur && !list.includes(cur) ? [cur, ...list] : list;
  });
  protected readonly txn = computed(() => this.store.transactionFor(this.fileId()));
  protected readonly url = signal<string | null>(null);
  protected readonly safeUrl = signal<SafeResourceUrl | null>(null);
  protected readonly isImage = computed(() =>
    /^image\/(png|jpe?g|gif|webp)$/.test(this.file()?.mime_type ?? ''),
  );
  protected readonly isPdf = computed(() => this.file()?.mime_type === 'application/pdf');

  constructor() {
    effect(() => {
      const f = this.file();
      const path = f && !f.archived_at ? f.storage_path : undefined;
      untracked(() => this.revoke());
      if (!path) return;
      this.store.backend
        .fileUrl(path)
        .then((u) => {
          this.url.set(u);
          this.safeUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(u));
        })
        .catch(() => this.url.set(null));
    });
  }

  ngOnDestroy(): void {
    this.revoke();
  }

  private revoke(): void {
    const u = this.url();
    if (u?.startsWith('blob:')) URL.revokeObjectURL(u);
    this.url.set(null);
    this.safeUrl.set(null);
  }

  protected async rename(name: string): Promise<void> {
    const f = this.file();
    name = name.trim();
    if (!f || !name || name === f.file_name) return;
    await this.store.updateFile(f.id, { file_name: name });
    this.toast.show('File renamed');
  }

  protected async move(folder: string): Promise<void> {
    const f = this.file();
    if (!f || folder === f.folder_path) return;
    await this.store.updateFile(f.id, { folder_path: folder });
    this.toast.show(`Moved to ${folder.split('/').join(' / ')}`);
  }

  protected async download(): Promise<void> {
    const f = this.file();
    if (f) await downloadStored(this.store.backend, f);
  }

  protected readonly deleting = signal(false);

  protected async remove(): Promise<void> {
    this.deleting.set(false);
    const f = this.file();
    if (!f) return;
    await this.store.deleteFile(f);
    this.toast.show('File deleted');
    this.closed.emit();
  }
}
