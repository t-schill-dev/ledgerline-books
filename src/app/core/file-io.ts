import { zipSync } from 'fflate';
import { Backend } from './backend';
import { FileRecord } from './models';

/** A dropped or picked file with the folder path it came from, if any. */
export interface PickedFile {
  file: File;
  rel: string;
}

/** Reads dropped files and folders, walking into folders. */
export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const entries = [...dt.items]
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return [...dt.files].map((file) => ({ file, rel: '' }));
  const out: PickedFile[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
      out.push({ file, rel: e.fullPath.replace(/^\//, '') });
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      // readEntries returns results in batches until it returns an empty list.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) =>
          reader.readEntries(res, rej),
        );
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

export function filesFromInput(list: FileList | null): PickedFile[] {
  return [...(list ?? [])].map((file) => ({ file, rel: file.webkitRelativePath || '' }));
}

/** Starts a browser download of one stored file under its filed name. */
export async function downloadStored(backend: Backend, f: FileRecord): Promise<void> {
  const url = await backend.fileUrl(f.storage_path, f.file_name);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.file_name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Downloads several stored files as one .zip that keeps the folder structure. */
export async function downloadZip(
  backend: Backend,
  files: FileRecord[],
  zipName: string,
  stripPrefix = '',
): Promise<number> {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) {
    const url = await backend.fileUrl(f.storage_path);
    try {
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const folder = f.folder_path.startsWith(stripPrefix)
        ? f.folder_path.slice(stripPrefix.length).replace(/^\//, '')
        : f.folder_path;
      let path = folder ? `${folder}/${f.file_name}` : f.file_name;
      for (let n = 2; entries[path]; n++) path = path.replace(/(\.[^.]+)?$/, ` (${n})$1`);
      entries[path] = bytes;
    } finally {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    }
  }
  const zip = zipSync(entries, { level: 0 });
  const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = zipName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return Object.keys(entries).length;
}

export function sizeLabel(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
