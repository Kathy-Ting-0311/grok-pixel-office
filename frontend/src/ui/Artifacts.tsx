import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Presentation,
  X,
} from 'lucide-react';
import { fmtBytes, LANG_OF, type ArtifactKind, type ArtifactMeta } from '../../../shared/artifacts';
import { artifactsApi, type ArtifactPreview } from '../api';
import { useStore } from '../store';
import { CodeBlock, Markdown } from './Markdown';

/**
 * Files in chat and Results: image thumbnails (click for a full-screen viewer), attachment cards with a
 * preview where the browser can show the format safely, download, and copy (the real image, or the text).
 * Every file is fetched from the office server's session-guarded /api/artifacts routes; no local path is shown.
 */

const ICONS: Record<ArtifactKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  docx: FileText,
  xlsx: FileSpreadsheet,
  pptx: Presentation,
  markdown: FileText,
  text: FileText,
  code: FileCode,
  data: FileSpreadsheet,
  zip: FileArchive,
  file: File,
};
const LABEL: Record<ArtifactKind, string> = {
  image: 'Image',
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel',
  pptx: 'PowerPoint',
  markdown: 'Markdown',
  text: 'Text',
  code: 'Code',
  data: 'Data',
  zip: 'ZIP',
  file: 'File',
};
const previewable = (k: ArtifactKind) => k !== 'file';

// ---------------------------------------------------------------- viewer state

type Viewer = { items: ArtifactMeta[]; index: number; mode: 'image' | 'preview' } | null;
export const useViewer = create<{ viewer: Viewer; open: (items: ArtifactMeta[], index: number) => void; close: () => void }>(
  (set) => ({
    viewer: null,
    open: (items, index) =>
      set({ viewer: { items, index, mode: items[index]?.kind === 'image' ? 'image' : 'preview' } }),
    close: () => set({ viewer: null }),
  }),
);

const toast = (t: string, tone: 'good' | 'warn' = 'good') => useStore.getState().toast(t, tone);

/** Copies the real image (as PNG, which every clipboard accepts) — not its URL. */
export async function copyImage(a: ArtifactMeta) {
  try {
    if (!('ClipboardItem' in window) || !navigator.clipboard?.write) throw new Error('unsupported');
    const png = async () => {
      const blob = await (await fetch(artifactsApi.fileUrl(a.id), { credentials: 'same-origin' })).blob();
      if (blob.type === 'image/png') return blob;
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      return await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('encode'))), 'image/png'));
    };
    // Safari needs the promise inside the ClipboardItem to keep the user gesture.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
    toast('Image copied.');
  } catch {
    toast('This browser could not copy the image. Use Download instead.', 'warn');
  }
}

async function copyText(a: ArtifactMeta) {
  try {
    const p = await artifactsApi.preview(a.id);
    if (!p.text) throw new Error('none');
    await navigator.clipboard.writeText(p.text);
    toast(p.truncated ? 'Copied (first 64 KB).' : 'Copied.');
  } catch {
    toast('Nothing to copy from this file. Use Download instead.', 'warn');
  }
}

const canCopyText = (k: ArtifactKind) => ['markdown', 'text', 'code', 'data', 'docx', 'pptx', 'xlsx'].includes(k);

// ---------------------------------------------------------------- pieces

const tiny = 'inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-bold text-stone-600 hover:bg-paper hover:text-ink';

export function ArtifactActions({ a, onPreview }: { a: ArtifactMeta; onPreview?: () => void }) {
  return (
    <span className="flex flex-wrap items-center gap-0.5">
      {onPreview && previewable(a.kind) && (
        <button type="button" className={tiny} onClick={onPreview} data-testid="artifact-preview">
          <Eye size={10} /> {a.kind === 'image' ? 'View' : 'Preview'}
        </button>
      )}
      <a className={tiny} href={artifactsApi.fileUrl(a.id, true)} download={a.name} data-testid="artifact-download">
        <Download size={10} /> Download
      </a>
      {a.kind === 'image' && (
        <button type="button" className={tiny} onClick={() => void copyImage(a)} data-testid="artifact-copy-image">
          <Copy size={10} /> Copy image
        </button>
      )}
      {canCopyText(a.kind) && (
        <button type="button" className={tiny} onClick={() => void copyText(a)} data-testid="artifact-copy-text">
          <Copy size={10} /> Copy text
        </button>
      )}
    </span>
  );
}

/** Images as thumbnails, everything else as attachment cards. */
export function ArtifactGallery({ items, compact }: { items: ArtifactMeta[]; compact?: boolean }) {
  const open = useViewer((v) => v.open);
  const images = items.filter((a) => a.kind === 'image');
  const files = items.filter((a) => a.kind !== 'image');
  if (!items.length) return null;
  return (
    <div className="mt-1 flex flex-col gap-1" data-testid="artifact-gallery">
      {images.length > 0 && (
        <div className={`grid gap-1 ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {images.map((a) => (
            <figure key={a.id} className="overflow-hidden rounded-lg border-2 border-ink/15 bg-white" data-testid="artifact-image">
              <button
                type="button"
                className="block w-full bg-[repeating-conic-gradient(#eee_0_25%,#fff_0_50%)] bg-[length:12px_12px]"
                onClick={() => open(images, images.indexOf(a))}
                aria-label={`View ${a.name} full screen`}
              >
                <img
                  src={artifactsApi.fileUrl(a.id)}
                  alt={a.name}
                  loading="lazy"
                  className={`mx-auto block w-auto object-contain ${compact ? 'max-h-40' : 'max-h-72'}`}
                />
              </button>
              <figcaption className="flex items-center justify-between gap-1 px-1.5 py-0.5 text-[10px]">
                <span className="truncate font-bold" title={a.name}>{a.name}</span>
                <ArtifactActions a={a} />
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {files.map((a) => (
        <ArtifactCard key={a.id} a={a} onPreview={() => open(files, files.indexOf(a))} />
      ))}
    </div>
  );
}

export function ArtifactCard({ a, onPreview }: { a: ArtifactMeta; onPreview?: () => void }) {
  const Icon = ICONS[a.kind];
  return (
    <div className="flex items-center gap-2 rounded-lg border-2 border-ink/15 bg-white px-2 py-1" data-testid="artifact-card">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded bg-paper">
        <Icon size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-bold" title={a.name}>{a.name}</span>
        <span className="block text-[9px] uppercase text-stone-500">
          {LABEL[a.kind]} · {fmtBytes(a.size)}
        </span>
        <ArtifactActions a={a} onPreview={onPreview} />
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- full-screen viewer / preview

function PreviewBody({ a }: { a: ArtifactMeta }) {
  const [p, setP] = useState<ArtifactPreview | null | 'error'>(null);
  useEffect(() => {
    if (a.kind === 'pdf' || a.kind === 'image') return;
    let alive = true;
    setP(null);
    artifactsApi.preview(a.id).then((r) => alive && setP(r), () => alive && setP('error'));
    return () => {
      alive = false;
    };
  }, [a.id, a.kind]);
  if (a.kind === 'pdf')
    return (
      <iframe
        title={a.name}
        src={artifactsApi.fileUrl(a.id)}
        className="h-full min-h-[60vh] w-full rounded bg-white"
        data-testid="artifact-pdf"
      />
    );
  if (p === null) return <p className="p-4 text-xs text-stone-300">Loading preview…</p>;
  if (p === 'error' || p.kind === 'none')
    return <p className="p-4 text-xs text-stone-300">No preview for this file. Download it to open it.</p>;
  const note = p.truncated ? <p className="mt-1 text-[10px] text-stone-500">Preview shows the first 64 KB.</p> : null;
  if (p.kind === 'entries')
    return (
      <div className="rounded bg-white p-3 text-[11px]" data-testid="artifact-text-preview">
        <p className="mb-1 font-bold">{p.entries?.length ?? 0} files in this archive</p>
        <ul className="font-mono">
          {p.entries?.map((e) => (
            <li key={e.name} className="flex justify-between gap-3">
              <span className="truncate">{e.name}</span>
              <span className="text-stone-500">{fmtBytes(e.size)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  if (p.kind === 'table')
    return (
      <div className="overflow-auto rounded bg-white p-2" data-testid="artifact-text-preview">
        <table className="text-[11px]">
          <tbody>
            {(p.text ?? '').split('\n').map((row, i) => (
              <tr key={i} className="border-b border-ink/10">
                {row.split('\t').map((c, j) => (
                  <td key={j} className="whitespace-nowrap px-2 py-0.5">{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {note}
      </div>
    );
  return (
    <div className="rounded bg-white p-3 text-xs" data-testid="artifact-text-preview">
      {a.kind === 'markdown' ? (
        <Markdown text={p.text ?? ''} />
      ) : a.kind === 'code' || a.kind === 'data' ? (
        <CodeBlock code={p.text ?? ''} lang={LANG_OF(a.mime) ?? (a.name.split('.').pop() || undefined)} />
      ) : (
        <pre className="whitespace-pre-wrap break-words font-sans">{p.text}</pre>
      )}
      {note}
    </div>
  );
}

/** Mounted once (App). Esc closes it before any modal underneath. */
export function ArtifactViewer() {
  const viewer = useViewer((v) => v.viewer);
  const close = useViewer((v) => v.close);
  const a = viewer?.items[viewer.index];
  const many = (viewer?.items.length ?? 0) > 1;
  const go = (d: number) =>
    useViewer.setState((v) =>
      v.viewer
        ? { viewer: { ...v.viewer, index: (v.viewer.index + d + v.viewer.items.length) % v.viewer.items.length } }
        : v,
    );
  useEffect(() => {
    if (!viewer) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      } else if (many && e.key === 'ArrowRight') go(1);
      else if (many && e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  if (!viewer || !a) return null;
  return (
    <div
      className="absolute inset-0 z-[60] flex flex-col bg-ink/90 p-2 sm:p-4"
      role="dialog"
      aria-label={`${a.name} viewer`}
      data-viewer-open
      data-testid="artifact-viewer"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2 text-white">
        <span className="min-w-0 flex-1 truncate text-sm font-bold">{a.name}</span>
        <span className="text-[10px] opacity-70">{fmtBytes(a.size)}</span>
        <span className="rounded bg-white px-1">
          <ArtifactActions a={a} />
        </span>
        <button className="btn !px-1.5" onClick={close} aria-label="Close viewer" data-testid="artifact-viewer-close">
          <X size={14} />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center" onPointerDown={(e) => e.target === e.currentTarget && close()}>
        {a.kind === 'image' ? (
          <img
            src={artifactsApi.fileUrl(a.id)}
            alt={a.name}
            className="max-h-full max-w-full object-contain [image-rendering:auto]"
            data-testid="artifact-viewer-image"
          />
        ) : (
          <div className="scroll-thin h-full w-full max-w-4xl overflow-auto">
            <PreviewBody a={a} />
          </div>
        )}
        {many && (
          <>
            <button className="btn absolute left-1 top-1/2 !px-1" onClick={() => go(-1)} aria-label="Previous file">
              <ChevronLeft size={16} />
            </button>
            <button className="btn absolute right-1 top-1/2 !px-1" onClick={() => go(1)} aria-label="Next file">
              <ChevronRight size={16} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
