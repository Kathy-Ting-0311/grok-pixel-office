import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { FolderOpen, Paperclip, X } from 'lucide-react';
import { ARTIFACT_LIMITS, fmtBytes, isRaster, typeOf, type ArtifactMeta } from '../../../shared/artifacts';
import { artifactsApi } from '../api';
import { useComposerAssist, type Assist } from './ComposerAssist';

/**
 * The chat message box: multi-line text (Enter sends, Shift+Enter adds a line), files from the paperclip,
 * Cmd/Ctrl+V of an image or file, drag-and-drop anywhere on the chat, and "From Results" to reuse a file the
 * office already has. Each file is uploaded into the office workspace first (the server checks its type and
 * content); only then can the message be sent.
 */

export type Pending = { key: string; name: string; uploading?: boolean; error?: string; artifact?: ArtifactMeta; thumb?: string };

let seq = 0;

/** A name for a pasted image ("image.png" from the clipboard would collide). */
const pastedName = (f: File) => {
  if (f.name && f.name !== 'image.png') return f.name;
  const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
  return `pasted-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${ext}`;
};

export function Composer(props: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (t: string) => void;
  pending: Pending[];
  setPending: (fn: (p: Pending[]) => Pending[]) => void;
  disabled: boolean;
  placeholder: string;
  label: string;
  onSubmit: () => void;
  /** Engine name when the bot's engine reports it cannot take images. */
  imagesRefused?: string;
  /** "/" commands and (group chats) "@" mentions. */
  assist?: Assist;
  /** Test id of the text box (default `live-prompt-input`). */
  inputTestId?: string;
  /** Element whose area accepts dropped files (default: the Live MausBot tab). */
  dropHost?: string;
}) {
  const { pending, setPending } = props;
  const fileInput = useRef<HTMLInputElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [picker, setPicker] = useState<ArtifactMeta[] | null>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // A completion sets the caret right after React writes the new text (not a frame later, when fast typing
  // would already have landed and the caret would jump back).
  const caretAfter = useRef<number>(undefined);
  const focusAt = (pos: number) => {
    caretAfter.current = pos;
    setCaret(pos);
  };
  useLayoutEffect(() => {
    const pos = caretAfter.current;
    const el = props.inputRef.current;
    if (pos === undefined || !el) return;
    caretAfter.current = undefined;
    el.focus();
    el.setSelectionRange(pos, pos);
  }, [props.draft, props.inputRef]);
  const assist = useComposerAssist({
    assist: props.assist,
    draft: props.draft,
    setDraft: props.setDraft,
    caret,
    focused,
    focusAt,
    local: {
      attach: () => fileInput.current?.click(),
      clear: () => {
        props.setDraft('');
        setPending((p) => {
          for (const x of p) if (x.thumb) URL.revokeObjectURL(x.thumb);
          return [];
        });
      },
    },
  });

  const addFiles = (list: Iterable<File>) => {
    const files = [...list];
    const room = ARTIFACT_LIMITS.perMessage - pending.length;
    for (const [i, f] of files.entries()) {
      const name = pastedName(f);
      const key = `p${++seq}`;
      const error =
        i >= room
          ? `At most ${ARTIFACT_LIMITS.perMessage} files per message.`
          : !typeOf(name)
            ? 'This file type is not supported.'
            : f.size > ARTIFACT_LIMITS.bytes
              ? `Larger than ${fmtBytes(ARTIFACT_LIMITS.bytes)}.`
              : undefined;
      const thumb = !error && isRaster(name) ? URL.createObjectURL(f) : undefined;
      setPending((p) => [...p, { key, name, uploading: !error, error, thumb }]);
      if (error) continue;
      artifactsApi.upload(f, name).then(
        (artifact) => setPending((p) => p.map((x) => (x.key === key ? { ...x, uploading: false, artifact } : x))),
        (e: Error) => setPending((p) => p.map((x) => (x.key === key ? { ...x, uploading: false, error: e.message } : x))),
      );
    }
  };

  // Drop anywhere on the chat (the tab), not only on the box.
  useEffect(() => {
    const host = zone.current?.closest(props.dropHost ?? '[data-testid="live-tab"]') as HTMLElement | null;
    if (!host) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!host.contains(e.relatedTarget as Node | null)) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      setOver(false);
      if (!props.disabled) addFiles(e.dataTransfer.files);
    };
    host.addEventListener('dragover', over);
    host.addEventListener('dragleave', leave);
    host.addEventListener('drop', drop);
    return () => {
      host.removeEventListener('dragover', over);
      host.removeEventListener('dragleave', leave);
      host.removeEventListener('drop', drop);
    };
  });

  const remove = (key: string) =>
    setPending((p) => {
      const gone = p.find((x) => x.key === key);
      if (gone?.thumb) URL.revokeObjectURL(gone.thumb);
      return p.filter((x) => x.key !== key);
    });

  const reuse = (a: ArtifactMeta) => {
    setPicker(null);
    if (pending.some((p) => p.artifact?.id === a.id) || pending.length >= ARTIFACT_LIMITS.perMessage) return;
    setPending((p) => [...p, { key: `p${++seq}`, name: a.name, artifact: a }]);
  };

  const openPicker = async () => {
    if (picker) return setPicker(null);
    try {
      setPicker((await artifactsApi.list()).artifacts.slice(0, 60));
    } catch {
      setPicker([]);
    }
  };

  const refusedImage = props.imagesRefused && pending.some((p) => isRaster(p.name) && !p.error);
  const btn = 'btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]';

  return (
    <div ref={zone} className="relative mb-1" data-testid="live-composer">
      {over && (
        <div className="pointer-events-none absolute inset-x-0 -top-24 bottom-0 z-10 grid place-items-center rounded-xl border-2 border-dashed border-amber-500 bg-amber-50/90 text-xs font-bold">
          Drop files to attach
        </div>
      )}
      {pending.length > 0 && (
        <ul className="mb-1 flex flex-wrap gap-1" data-testid="live-pending">
          {pending.map((p) => (
            <li
              key={p.key}
              className={`flex max-w-[48%] items-center gap-1 rounded-lg border-2 bg-white px-1 py-0.5 text-[10px] ${p.error ? 'border-rose-400' : 'border-ink/15'}`}
              data-testid="live-pending-file"
            >
              {p.thumb || (p.artifact?.kind === 'image' && p.artifact) ? (
                <img
                  src={p.thumb ?? artifactsApi.fileUrl(p.artifact!.id)}
                  alt=""
                  className="h-7 w-7 shrink-0 rounded object-cover"
                />
              ) : (
                <Paperclip size={11} className="shrink-0" />
              )}
              <span className="min-w-0">
                <span className="block truncate font-bold" title={p.name}>{p.name}</span>
                <span className={`block ${p.error ? 'text-rose-700' : 'text-stone-500'}`}>
                  {p.error ?? (p.uploading ? 'Uploading…' : p.artifact ? fmtBytes(p.artifact.size) : '')}
                </span>
              </span>
              <button type="button" className="shrink-0 rounded p-0.5 hover:bg-paper" onClick={() => remove(p.key)} aria-label={`Remove ${p.name}`}>
                <X size={10} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {assist.view}
      {refusedImage && (
        <p className="mb-1 text-[10px] font-bold text-rose-700" role="alert" data-testid="live-image-unsupported">
          {props.imagesRefused} does not accept images in OpenMausBot. Change the model or remove the image.
        </p>
      )}
      <textarea
        ref={props.inputRef}
        rows={1}
        className="block max-h-32 min-h-[2rem] w-full resize-none rounded-xl bg-white px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-amber-400 disabled:bg-paper"
        maxLength={4000}
        placeholder={props.placeholder}
        value={props.draft}
        disabled={props.disabled}
        onChange={(e) => {
          props.setDraft(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          assist.onDraftChange();
          e.target.style.height = 'auto';
          e.target.style.height = `${Math.min(128, e.target.scrollHeight)}px`;
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (!files.length) return;
          e.preventDefault();
          addFiles(files);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (assist.onKeyDown(e, props.onSubmit)) return;
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            props.onSubmit();
          }
        }}
        aria-label={props.label}
        aria-autocomplete={props.assist ? 'list' : undefined}
        aria-expanded={props.assist ? assist.menuOpen : undefined}
        data-testid={props.inputTestId ?? 'live-prompt-input'}
      />
      <div className="mt-1 flex items-center gap-1">
        <button type="button" className={btn} disabled={props.disabled} onClick={() => fileInput.current?.click()} data-testid="live-attach">
          <Paperclip size={10} /> Attach
        </button>
        <button type="button" className={btn} disabled={props.disabled} onClick={() => void openPicker()} data-testid="live-attach-results">
          <FolderOpen size={10} /> From Results
        </button>
        <span className="ml-auto text-[9px] text-stone-500">
          {assist.running ? 'Running…' : `Enter to send · Shift+Enter new line${props.assist ? ' · / commands' : ''}${props.assist?.scope === 'group' ? ' · @ mention' : ''}`}
        </span>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
          data-testid="live-file-input"
        />
      </div>
      {picker && (
        <div className="absolute bottom-full left-0 right-0 z-20 mb-1 max-h-56 overflow-auto rounded-xl border-2 border-ink bg-white p-1 shadow-lg" data-testid="live-artifact-picker">
          {picker.length === 0 && <p className="p-2 text-[11px] text-stone-500">No files yet.</p>}
          {picker.map((a) => (
            <button
              key={a.id}
              type="button"
              className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-[11px] hover:bg-paper"
              onClick={() => reuse(a)}
            >
              {a.kind === 'image' ? (
                <img src={artifactsApi.fileUrl(a.id)} alt="" className="h-7 w-7 rounded object-cover" />
              ) : (
                <Paperclip size={12} />
              )}
              <span className="min-w-0 flex-1 truncate font-bold">{a.name}</span>
              <span className="text-[9px] text-stone-500">{a.origin === 'bot' ? 'from a bot' : 'uploaded'} · {fmtBytes(a.size)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
