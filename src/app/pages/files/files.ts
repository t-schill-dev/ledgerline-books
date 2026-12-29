import { APP_CONFIG } from '../../core/app-config';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import {
  downloadStored,
  downloadZip,
  filesFromDrop,
  filesFromInput,
  PickedFile,
  sizeLabel,
} from '../../core/file-io';
import {
  allFolders,
  extensionOf,
  FileGuess,
  fileNameFor,
  isJunk,
  KIND_LABEL,
  NEEDS_FOLDER,
  readFromName,
  subFolders,
  TOP_FOLDERS,
} from '../../core/filing';
import { money, shortDate, today } from '../../core/format';
import { FileRecord } from '../../core/models';
import {
  candidatesForFile,
  filesWithoutTransaction,
  transactionGaps,
} from '../../core/receipt-gaps';
import { sampleFiles } from '../../data/sample-files';
import { Icon } from '../../layout/icon';
import { PageHead } from '../../layout/page-head';
import { ConfirmDelete } from '../../shared/confirm-delete';
import { FileDrawer } from '../../shared/file-drawer';
import { Toast } from '../../shared/toast.service';
import { TxnDrawer } from '../../shared/txn-drawer';

/** A file waiting for the owner to confirm its name and folder before it is stored. */
interface Pending {
  key: string;
  file: File;
  rel: string;
  guess: FileGuess;
  name: string;
  folder: string;
  hash: string;
  duplicateOf: FileRecord | null;
  saving: boolean;
}

const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Files: upload single files or whole folders, confirm the proposed name and
 * folder, then browse Expenses / Income (by category), Statements and Tax documents.
 */
@Component({
  selector: 'app-files',
  imports: [FormsModule, NgTemplateOutlet, PageHead, Icon, FileDrawer, TxnDrawer, ConfirmDelete],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './files.html',
})
export class Files {
  /** Folder being viewed, from ?path=Expenses/Supplies. */
  readonly path = input<string>('');
  /** File to open, from ?open=<id>. */
  readonly open = input<string>('');
  protected readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
  protected readonly size = sizeLabel;
  protected readonly retentionYears = APP_CONFIG.recordRetentionYears;
  protected kindName(k: string): string {
    return KIND_LABEL[k as keyof typeof KIND_LABEL] ?? 'Document';
  }
  protected readonly topFolders = TOP_FOLDERS;

  protected readonly q = signal('');
  protected readonly dragging = signal(false);
  protected readonly reading = signal(0);
  protected readonly zipping = signal(false);
  protected readonly inbox = signal<Pending[]>([]);
  protected readonly txnOpen = signal<string | null>(null);

  // ---------------------------------------------------------------- to match up
  protected readonly gapView = signal<'receipts' | 'invoices' | 'files' | null>(null);
  protected readonly gapAll = signal(false);
  protected readonly GAP_ROWS = 10;

  protected pickGap(v: 'receipts' | 'invoices' | 'files'): void {
    this.gapView.set(this.gapView() === v ? null : v);
    this.gapAll.set(false);
  }
  protected readonly gapYear = signal(new Date().getFullYear());
  protected readonly gapMin = signal(0);
  protected readonly gapYears = computed(() => {
    const ys = new Set([new Date().getFullYear()]);
    this.store.ledger().forEach((t) => ys.add(Number(t.txn_date.slice(0, 4))));
    return [...ys].sort((a, b) => b - a);
  });
  protected readonly gaps = computed(() =>
    transactionGaps(
      this.store.ledger(),
      this.store.categories(),
      this.store.fileLinks(),
      this.gapYear(),
      this.gapMin(),
    ),
  );
  protected readonly looseFiles = computed(() =>
    filesWithoutTransaction(this.store.files(), this.store.fileLinks()),
  );

  protected candidates(f: FileRecord) {
    return candidatesForFile(f, this.store.ledger(), this.store.fileLinks());
  }

  protected async attachTo(f: FileRecord, txnId: string): Promise<void> {
    if (!txnId) return;
    await this.store.linkFile(txnId, f.id);
    this.toast.show(`Attached ${f.file_name}`);
  }

  protected readonly parts = computed(() => (this.path() ? this.path().split('/') : []));
  protected readonly crumbs = computed(() =>
    this.parts().map((name, i) => ({
      name,
      path: this.parts()
        .slice(0, i + 1)
        .join('/'),
    })),
  );
  protected readonly folderChoices = computed(() => allFolders(this.store.categories()));
  protected readonly files = computed(() =>
    [...this.store.files()].sort(
      (a, b) =>
        (b.doc_date ?? '').localeCompare(a.doc_date ?? '') ||
        b.uploaded_at.localeCompare(a.uploaded_at),
    ),
  );
  protected readonly inPath = computed(() => {
    const p = this.path();
    return this.files().filter(
      (f) => !p || f.folder_path === p || f.folder_path.startsWith(p + '/'),
    );
  });
  protected readonly topCards = computed(() =>
    TOP_FOLDERS.map((t) => ({
      ...t,
      count: this.files().filter((f) => f.folder_path.split('/')[0] === t.name).length,
    })),
  );
  /** Subfolders of the current top folder, with "Needs a folder" when it holds anything. */
  protected readonly subCards = computed(() => {
    const parts = this.parts();
    if (parts.length !== 1) return [];
    const names = subFolders(parts[0], this.store.categories()).map((c) => c.name);
    const counts = new Map<string, number>();
    this.inPath().forEach((f) => {
      const sub = f.folder_path.split('/')[1];
      if (sub) counts.set(sub, (counts.get(sub) ?? 0) + 1);
    });
    // Keep folders whose category was later turned off, so nothing is hidden.
    counts.forEach((_, n) => !names.includes(n) && names.push(n));
    return names
      .map((name) => ({ name, path: `${parts[0]}/${name}`, count: counts.get(name) ?? 0 }))
      .sort((a, b) => Number(b.count > 0) - Number(a.count > 0));
  });
  protected readonly showEmpty = signal(false);
  protected readonly visibleSubs = computed(() =>
    this.showEmpty() ? this.subCards() : this.subCards().filter((s) => s.count),
  );
  protected readonly emptySubs = computed(() => this.subCards().filter((s) => !s.count).length);
  protected readonly here = computed(() =>
    this.inPath().filter((f) => f.folder_path === this.path()),
  );
  protected readonly hits = computed(() => {
    const q = this.q().trim().toLowerCase();
    if (!q) return [];
    return this.files().filter((f) =>
      [f.file_name, f.original_name, f.vendor_name, f.folder_path]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  });
  protected readonly dupCount = computed(() => this.inbox().filter((p) => p.duplicateOf).length);
  protected readonly readyCount = computed(
    () => this.inbox().filter((p) => this.isReady(p)).length,
  );

  protected go(path: string): void {
    this.q.set('');
    this.showEmpty.set(false);
    void this.router.navigate(['/files'], { queryParams: path ? { path } : {} });
  }

  protected openFile(id: string | null): void {
    void this.router.navigate(['/files'], {
      queryParams: { ...(this.path() ? { path: this.path() } : {}), ...(id ? { open: id } : {}) },
    });
  }

  protected linkedTxn(fileId: string) {
    return this.store.transactionFor(fileId);
  }

  protected linkedTxnFor(txnId: string) {
    return this.store.transactions().find((t) => t.id === txnId);
  }

  protected isReady(p: Pending): boolean {
    return !p.duplicateOf && p.folder !== NEEDS_FOLDER && !!p.name.trim();
  }

  // ---------------------------------------------------------------- upload

  protected async onDrop(e: DragEvent): Promise<void> {
    e.preventDefault();
    this.dragging.set(false);
    if (e.dataTransfer) await this.queue(await filesFromDrop(e.dataTransfer));
  }

  protected async onPick(e: Event): Promise<void> {
    const el = e.target as HTMLInputElement;
    const picked = filesFromInput(el.files);
    el.value = '';
    await this.queue(picked);
  }

  protected async useSamples(): Promise<void> {
    await this.queue((await sampleFiles()).map((file) => ({ file, rel: '' })));
  }

  private async queue(picked: PickedFile[]): Promise<void> {
    const list = picked.filter((p) => !isJunk(p.file.name) && p.file.size > 0);
    if (!list.length) return this.toast.show('No files found in that selection');
    const tooBig = list.filter((p) => p.file.size > MAX_BYTES);
    const ok = list.filter((p) => p.file.size <= MAX_BYTES);
    if (tooBig.length)
      this.toast.show(`${tooBig.length} skipped: files over 25 MB can't be stored`);
    this.reading.update((n) => n + ok.length);
    const ctx = {
      categories: this.store.categories(),
      rules: this.store.rules(),
      ledger: this.store.ledger(),
    };
    const queued = this.inbox().map((p) => p.hash);
    for (const { file, rel } of ok) {
      const { hash, existing } = await this.store.findDuplicate(file);
      if (queued.includes(hash)) {
        this.reading.update((n) => n - 1);
        continue;
      }
      queued.push(hash);
      const guess = readFromName(file, ctx);
      this.inbox.update((list) => [
        ...list,
        {
          key: crypto.randomUUID(),
          file,
          rel,
          guess,
          name: fileNameFor(guess, extensionOf(file.name)),
          folder: guess.folder,
          hash,
          duplicateOf: existing,
          saving: false,
        },
      ]);
      this.reading.update((n) => n - 1);
    }
  }

  protected setPending(key: string, patch: Partial<Pending>): void {
    this.inbox.update((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  }

  protected drop(key: string): void {
    this.inbox.update((list) => list.filter((p) => p.key !== key));
  }

  protected async file(p: Pending, quiet = false): Promise<boolean> {
    if (!this.isReady(p) || p.saving) return false;
    this.setPending(p.key, { saving: true });
    try {
      const g = p.guess;
      await this.store.saveFile(p.file, {
        file_name: p.name.trim(),
        original_name: p.rel || p.file.name,
        folder_path: p.folder,
        kind: g.kind,
        vendor_name: g.vendor === 'Unknown' ? null : g.vendor,
        amount: g.amount,
        doc_date: g.date || today(),
        transaction_id: g.transactionId,
        hash: p.hash,
      });
      this.drop(p.key);
      if (!quiet) this.toast.show(`Filed in ${p.folder.split('/').join(' / ')}`);
      return true;
    } catch (e) {
      this.setPending(p.key, { saving: false });
      this.toast.show(`Couldn't store ${p.file.name}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  protected async fileAll(): Promise<void> {
    let n = 0;
    for (const p of this.inbox().filter((x) => this.isReady(x))) if (await this.file(p, true)) n++;
    this.toast.show(`Filed ${n} ${n === 1 ? 'file' : 'files'}`);
  }

  protected clearDuplicates(): void {
    this.inbox.update((list) => list.filter((p) => !p.duplicateOf));
  }

  // ---------------------------------------------------------------- download

  protected async download(f: FileRecord, e: Event): Promise<void> {
    e.stopPropagation();
    await downloadStored(this.store.backend, f);
  }

  protected readonly deleting = signal<FileRecord | null>(null);

  protected remove(f: FileRecord, e: Event): void {
    e.stopPropagation();
    this.deleting.set(f);
  }

  protected async confirmRemove(): Promise<void> {
    const f = this.deleting();
    this.deleting.set(null);
    if (!f) return;
    await this.store.deleteFile(f);
    this.toast.show('File deleted');
  }

  protected async downloadZip(): Promise<void> {
    const list = this.inPath().filter((f) => !f.archived_at);
    if (!list.length) return this.toast.show('This folder is empty');
    this.zipping.set(true);
    try {
      const name = (this.parts().at(-1) ?? 'Ledgerline files').replace(/[^\w -]+/g, '');
      const parent = this.parts().slice(0, -1).join('/');
      const n = await downloadZip(this.store.backend, list, `${name}.zip`, parent);
      this.toast.show(`Downloaded ${n} ${n === 1 ? 'file' : 'files'} as ${name}.zip`);
    } catch (e) {
      this.toast.show(`Download failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.zipping.set(false);
    }
  }
}
