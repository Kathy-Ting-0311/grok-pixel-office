import { useLiveFlag } from './liveFlag';
import { activityLabels } from '../../../shared/liveControl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RefreshCw, Send, Square } from 'lucide-react';
import { isRaster, type ArtifactMeta } from '../../../shared/artifacts';
import { artifactsApi, resultsSignal } from '../api';
import { ArtifactGallery } from '../ui/Artifacts';
import { Composer, type Pending } from './Composer';
import {
  classifySend,
  type LiveMessage,
  type LiveState,
  type LiveStatus,
} from '../../../shared/liveControl';
import type { Bot } from '../../../shared/types';
import { ThinkingDots } from './ThinkingDots';
import { chatTranscript } from './chatTranscript';
import { fmtTime } from '../ui/common';
import { ModelPicker } from './ModelPicker';
import { setBotModel, useModelCatalog } from './models';
import type { ModelSelection } from '../../../shared/mausbotModels';
import type { CommandId } from '../../../shared/chatCommands';
import { useStore } from '../store';
import { threadSignal } from './signals';
import { BotAvatar } from '../ui/BotAvatar';
import { Markdown } from '../ui/Markdown';

/**
 * "Live MausBot" tab: the real conversation of the OpenMausBot mapped to this character, read through
 * the local server. The message box sends straight to OpenMausBot (the office is a first-class client),
 * with files attached from the office workspace; the reply and any files the bot sends are read back
 * (files through the official `export`). Internal activity, reasoning and tool calls never show here.
 */

const POLL_MS = 5000;

const req = async <T,>(url: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> => {
  const r = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
    },
    // Fastify rejects an empty body sent as JSON, so POSTs always carry one.
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
};

const stateLook: Record<LiveState, [string, string]> = {
  starting: ['bg-amber-400', 'Connecting…'],
  ok: ['bg-emerald-500', 'Live'],
  degraded: ['bg-amber-500', 'Live (retrying)'],
  paused: ['bg-stone-400', 'Paused'],
  'off-error': ['bg-rose-500', 'Off (errors)'],
  unavailable: ['bg-rose-500', 'Unavailable'],
  stopped: ['bg-stone-400', 'Stopped'],
};

export function LiveMausBotTab({ bot }: { bot: Bot }) {
  const [status, setStatus] = useState<LiveStatus>();
  const [transcript, setTranscript] = useState<{ messages: LiveMessage[]; polledAt?: string }>();
  const messages = transcript?.messages;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Pending[]>([]);
  const [files, setFiles] = useState<ArtifactMeta[]>([]);
  const [sending, setSending] = useState(false);
  const [promptError, setPromptError] = useState<string>();
  const [modelBusy, setModelBusy] = useState(false);
  const [modelError, setModelError] = useState<string>();
  const [modelNote, setModelNote] = useState<string>();
  const [cmdNote, setCmdNote] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const first = bot.name.split(' ')[0];

  const agentId = status?.mapping?.find((m) => m.rosterId === bot.id)?.agentId;
  const thread = agentId ? status?.threads.find((t) => t.id === agentId) : undefined;
  const activity = useLiveFlag(s => agentId ? s.activity?.bots[agentId] : undefined);
  const [receiptAt, setReceiptAt] = useState(0);
  const working = activity === 'working' || activity === 'waiting on teammates';
  const [wasWorking, setWasWorking] = useState(false);
  const [finishedAt, setFinishedAt] = useState(0);
  if (working && !wasWorking) setWasWorking(true);
  if (wasWorking && activity && !working) {
    setWasWorking(false);
    setFinishedAt(Date.now());
  }
  // Activity and transcripts poll independently. Wait for a transcript read after completion.
  const settling = finishedAt > (Date.parse(transcript?.polledAt ?? '') || 0);
  const latestOwner = messages?.findLast(m => m.attribution === 'owner' && m.raw.kind === 'text' && !m.placeholder);
  const turnStart = latestOwner ? Date.parse(latestOwner.timestamp) : 0;
  const live = status?.state === 'ok' && !error;
  const pendingSend = receiptAt > 0 && !messages?.some(m =>
    m.senderId === agentId && m.raw.kind === 'text' && !m.raw.internal && !m.placeholder &&
    Date.parse(m.timestamp) >= receiptAt);
  const canWait = activity !== 'failed' && activity !== 'paused' && activity !== 'waiting on you';
  if (!canWait && receiptAt && !sending) setReceiptAt(0);
  const hold = working || wasWorking || settling || sending || pendingSend;
  const showDots = live && canWait && hold;
  const holdFrom = canWait && hold ? Math.max(receiptAt, turnStart) : Infinity;
  // Files: the bot's (by OpenMausBot message id) and the user's own attachments (by artifact id).
  const fileIndex = useMemo(() => {
    const byMessage = new Map<string, ArtifactMeta[]>();
    const byId = new Map<string, ArtifactMeta>();
    for (const a of files) {
      byId.set(a.id, a);
      if (a.origin === 'bot' && a.messageId)
        byMessage.set(a.messageId, [...(byMessage.get(a.messageId) ?? []), a]);
    }
    return { byMessage, byId, carriers: new Set(byMessage.keys()) };
  }, [files]);
  const visible = chatTranscript(messages ?? [], holdFrom, fileIndex.carriers);
  const lastVisibleKey = `${visible.at(-1)?.message.key}:${visible.at(-1)?.fileMessageIds.length}`;
  const activityText = live && activity ? activityLabels[activity] : 'Status unavailable';
  const known = !!thread;
  const models = useModelCatalog(!!agentId);
  const currentModel = status?.agents.find((a) => a.id === agentId)?.model;
  const engine = currentModel ? models.catalog?.engines.find((e) => e.id === currentModel.engine) : undefined;
  const imagesRefused = engine?.images === false;

  // Artifacts are synced by the server after each turn; re-read them with the transcript and on sync events.
  const messageCount = messages?.length ?? 0;
  useEffect(() => {
    if (!agentId) return;
    let alive = true;
    const load = () =>
      artifactsApi.list().then(
        (r) => alive && setFiles(r.artifacts.filter((a) => a.origin === 'upload' || a.botId === agentId)),
        () => undefined,
      );
    void load();
    resultsSignal.listeners.add(load);
    return () => {
      alive = false;
      resultsSignal.listeners.delete(load);
    };
  }, [agentId, messageCount]);

  /** Applies a model choice in OpenMausBot right away, like OpenMausBot's own picker. */
  const changeModel = async (next: ModelSelection | undefined) => {
    if (!agentId || !next || sending || modelBusy) return;
    setModelBusy(true);
    setModelError(undefined);
    setModelNote(undefined);
    try {
      const applied = await setBotModel(agentId, next);
      setStatus((s) =>
        s && {
          ...s,
          agents: s.agents.map((a) => (a.id === agentId ? { ...a, model: applied } : a)),
        },
      );
      setModelNote('Model changed in OpenMausBot.');
    } catch (e) {
      setModelError((e as Error).message);
    } finally {
      setModelBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    const load = () =>
      req<LiveStatus>('/api/live-control/status').then(
        (s) => alive && (setStatus(s), setError(undefined)),
        (e: Error) => alive && setError(e.message),
      );
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  // The open conversation is polled faster by the adapter; cleared when the tab closes.
  useEffect(() => {
    if (!agentId || !known) return;
    void req('/api/live-control/active', 'POST', { id: agentId }).catch(() => {});
    return () => void req('/api/live-control/active', 'POST', {}).catch(() => {});
  }, [agentId, known]);

  useEffect(() => {
    if (!agentId || !known) return;
    let alive = true;
    const load = () =>
      req<{ messages: LiveMessage[]; polledAt?: string }>(`/api/live-control/thread/${agentId}`).then(
        (r) => alive && setTranscript(r),
        () => alive && setTranscript(undefined),
      );
    void load();
    // Pushed by the server the moment this conversation changes; the poll is only the fallback.
    const onThread = (id: string) => id === agentId && void load();
    threadSignal.listeners.add(onThread);
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      threadSignal.listeners.delete(onThread);
      clearInterval(t);
    };
  }, [agentId, known]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastVisibleKey, showDots]);

  const act = async (path: 'pause' | 'resume' | 'reconnect') => {
    setBusy(true);
    try {
      setStatus(await req<LiveStatus>(`/api/live-control/${path}`, 'POST'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const draftText = draft.trim();
  const ready = pending.filter((p) => p.artifact).map((p) => p.artifact!);
  const uploading = pending.some((p) => p.uploading);
  const imageBlocked = imagesRefused && ready.some((a) => isRaster(a.name));
  const hasContent = !!draftText || ready.length > 0;
  const findFirst = !agentId && !!status?.paused;

  /** Send straight to OpenMausBot. The CLI's --send-id makes a repeat idempotent at the source. */
  const send = async (opts: { task?: boolean; text?: string } = {}) => {
    const text = opts.text ?? draftText;
    if (!agentId || !(text || ready.length) || sendBlocked) return;
    setReceiptAt(Date.now());
    setSending(true);
    setPromptError(undefined);

    try {
      const res = await fetch('/api/live-control/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: agentId,
          text,
          confirm: true,
          ...(opts.task ? { task: 'new', title: text.split('\n')[0].slice(0, 100) } : {}),
          ...(ready.length ? { attachments: ready.map((a) => a.id) } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      const outcome = classifySend(res.status, body);
      if (outcome === 'sent') {
        if (opts.task) setCmdNote('New conversation started in OpenMausBot.');
        setDraft('');
        setPending([]);
        inputRef.current?.focus();
        if (status?.paused) await act('resume');
        return;
      }
      setReceiptAt(0);
      if (outcome === 'unknown') {
        setPromptError(
          body.error ??
            'The office could not confirm delivery. Check the conversation before sending again.',
        );
        return;
      }
      setPromptError(body.error ?? 'OpenMausBot refused the send.');
    } catch {
      setReceiptAt(0);
      setPromptError(
        'Could not confirm whether the message was sent. Check the conversation before trying again.',
      );
    } finally {
      setSending(false);
    }
  };

  /** Stop the bot's current turn. */
  const interrupt = async () => {
    if (!agentId) return;
    setBusy(true);
    setPromptError(undefined);
    try {
      await req(`/api/live-control/interrupt/${agentId}`, 'POST');
      setReceiptAt(0);
    } catch (e) {
      setPromptError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** "/" commands: real actions only; an error text is shown under the box. */
  const onCommand = async (id: CommandId, args: string): Promise<string | void> => {
    setCmdNote(undefined);
    if (!agentId) return 'This character has no OpenMausBot bot.';
    switch (id) {
      case 'task':
      case 'new': {
        if (!args && !ready.length) return id === 'task' ? 'Write the task: /task TEXT' : 'OpenMausBot starts a conversation with its first message: /new TEXT';
        if (sendBlocked) return status?.send.enabled === false ? status.send.reason ?? 'Sending is off.' : 'Not ready to send yet.';
        return void (await send({ task: true, text: args || 'New conversation' }));
      }
      case 'status': {
        const m = currentModel ? `${engine?.name ?? currentModel.engine} · ${currentModel.model}` : 'unknown model';
        return void setCmdNote(`${bot.name}: ${activityText} · connection ${look[1]} · ${m}${thread ? '' : ' · no conversation read yet'}`);
      }
      case 'stop':
        if (!known) return 'There is no conversation to stop.';
        await interrupt();
        return void setCmdNote('Stop sent to OpenMausBot.');
      case 'model': {
        if (!args) {
          const el = document.querySelector<HTMLElement>('[data-testid="live-model-picker"] button, [data-testid="live-model-picker"] select');
          el?.focus();
          el?.click();
          return el ? undefined : 'The model list is not available yet.';
        }
        const q = args.toLowerCase();
        const all = (models.catalog?.engines ?? []).filter((e) => e.ready).flatMap((e) => e.models.map((mo) => ({ e, mo })));
        const exact = all.filter(({ e, mo }) => [mo.id, mo.label, `${e.id}/${mo.id}`].some((x) => x.toLowerCase() === q));
        const hits = exact.length ? exact : all.filter(({ mo }) => mo.label.toLowerCase().includes(q) || mo.id.toLowerCase().includes(q));
        if (!hits.length) return `No model matches “${args}”. Type /model to open the list.`;
        if (hits.length > 1) return `“${args}” matches ${hits.length} models (${hits.slice(0, 4).map(({ mo }) => mo.label).join(', ')}…). Be more specific.`;
        await changeModel({ engine: hits[0].e.id, model: hits[0].mo.id });
        return;
      }
      case 'skills':
        window.dispatchEvent(new CustomEvent('open-profile', { detail: bot.id }));
        return;
      case 'results':
        useStore.getState().openModal('results');
        return;
      default:
        return `/${id} is handled by the message box.`;
    }
  };

  const submit = () => {
    if (findFirst) return void act('resume');
    if (hasContent && agentId) return void send();
  };

  const look = status ? stateLook[status.state] : (['bg-stone-300', 'Checking…'] as const);
  const off = status?.state === 'off-error' || status?.state === 'unavailable';
  const btn = 'btn !min-h-0 !px-1.5 !py-0 !text-[10px]';
  const sendBlocked = !status?.send.enabled || off || sending || modelBusy || !agentId || uploading || imageBlocked;
  const sendDisabled = sendBlocked || !hasContent;

  let body: React.ReactNode;
  if (error && !status)
    body = <Note testId="live-unavailable">Live data unavailable: {error}</Note>;
  else if (!status) body = <Note>Checking Live Control…</Note>;
  else if (!agentId)
    body = (
      <Note testId="live-unmapped">
        {status.agents.length
          ? `No OpenMausBot is mapped to ${bot.name}.`
          : 'Live data unavailable: no OpenMausBot bots have been read yet.'}
      </Note>
    );
  else if (!messages)
    body = showDots ? null : (
      <Note testId="live-unavailable">
        Live data unavailable{status.paused ? ' while paused' : ''}: this conversation has not been
        read yet.
      </Note>
    );
  else if (!visible.length && !showDots) body = <Note>No messages yet.</Note>;
  else
    body = (
      <>
        <ol
          className="flex flex-col"
          aria-label={`Live transcript with ${bot.name}`}
          data-testid="live-messages"
        >
          {visible.map(({ message: m, fileMessageIds }) => {
            const mine = m.attribution === 'owner';
            const who = mine ? 'You' : bot.name;
            const shown = mine
              ? (m.attachments ?? []).flatMap((x) => {
                  const a = x.artifactId ? fileIndex.byId.get(x.artifactId) : undefined;
                  return a ? [a] : [];
                })
              : fileMessageIds.flatMap((id) => fileIndex.byMessage.get(id) ?? []);
            const missing = mine ? (m.attachments ?? []).filter((x) => !x.artifactId || !fileIndex.byId.has(x.artifactId)) : [];
            return (
              <li
                key={m.key}
                className={`mt-2 flex items-start gap-1.5 ${mine ? 'flex-row-reverse' : ''}`}
                data-testid="live-msg"
              >
                {/* The sender's own bot id (this conversation's bot), never a name match. */}
                {!mine && <BotAvatar id={m.senderId} size={22} className="mt-0.5" />}
                <div
                  className={`min-w-0 max-w-[85%] break-words rounded-xl px-2 py-1 text-xs ${mine ? 'rounded-br-sm bg-amber-100' : 'rounded-bl-sm bg-white'} ${shown.length ? 'min-w-[60%]' : ''}`}
                >
                  <div className="flex items-center gap-1 text-[10px] font-bold">
                    {who}
                  </div>
                  {m.text.trim() && <Markdown text={m.text} />}
                  {shown.length > 0 && <ArtifactGallery items={shown} compact />}
                  {missing.map((x, i) => (
                    <span key={i} className="mt-0.5 block text-[10px] text-stone-500" data-testid="live-attachment-missing">
                      📎 {x.name}
                    </span>
                  ))}
                  <div className="text-right text-[9px] leading-3 text-stone-400">
                    {fmtTime(m.timestamp)}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="live-tab">
      <div
        className="flex flex-wrap items-center gap-1.5 px-3 pb-1 text-[10px]"
        data-testid="live-indicator"
      >
        <span className={`h-2 w-2 rounded-full ${look[0]}`} aria-hidden />
        <span className="font-bold" data-testid="live-state">
          {look[1]}
        </span>
        {!showDots && <span role="status" data-testid="bot-activity">{activityText}</span>}
        <span className="ml-auto flex gap-1">
          {status && !off && (
            <>
              <button
                className={btn}
                disabled={busy}
                onClick={() => void act(status.paused ? 'resume' : 'pause')}
                aria-label={status.paused ? 'Resume live reading' : 'Pause live reading'}
                data-testid="live-toggle"
              >
                {status.paused ? <Play size={10} /> : <Pause size={10} />}
                {status.paused ? ' Resume' : ' Pause'}
              </button>
              {known && (
                <button
                  className={btn}
                  disabled={busy}
                  onClick={() => void interrupt()}
                  aria-label="Stop the current turn"
                  data-testid="live-interrupt"
                >
                  <Square size={9} /> Stop
                </button>
              )}
            </>
          )}
          {off && (
            <button
              className={btn}
              disabled={busy}
              onClick={() => void act('reconnect')}
              data-testid="live-reconnect"
            >
              <RefreshCw size={10} /> Reconnect
            </button>
          )}
        </span>
        {status?.reason && (
          <p className="w-full text-stone-600" data-testid="live-reason">
            {off ? 'Live connection unavailable. Use Reconnect to try again.' : 'Reconnecting to OpenMausBot…'}
          </p>
        )}
        {error && status && (
          <p className="w-full text-rose-700" role="alert" data-testid="live-error">
            {error}
          </p>
        )}
        {agentId && (
          <div className="w-full pt-1" data-testid="live-model">
            <div className="mb-0.5 flex items-center gap-1">
              <span className="font-bold">Model</span>
              {modelBusy && <span className="text-stone-500">Changing…</span>}
              {modelNote && !modelBusy && (
                <span className="text-emerald-700" data-testid="live-model-note">
                  {modelNote}
                </span>
              )}
            </div>
            <ModelPicker
              catalog={models.catalog}
              value={currentModel}
              onChange={(m) => void changeModel(m)}
              refreshing={models.refreshing}
              onRefresh={() => void models.refresh()}
              loadError={models.error}
              disabled={modelBusy || sending || off}
              testId="live-model-picker"
              label={`${bot.name}'s model`}
            />
            {modelError && (
              <p className="mt-0.5 font-bold text-rose-700" role="alert" data-testid="live-model-error">
                {modelError}
              </p>
            )}
          </div>
        )}
      </div>
      <div ref={scroller} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-1">
        {body}
        {showDots && <ThinkingDots />}
      </div>
      <div className="px-3 pb-2 pt-1">
        {agentId && (
          <Composer
            inputRef={inputRef}
            draft={draft}
            setDraft={(t) => {
              setDraft(t);
              setPromptError(undefined);
            }}
            pending={pending}
            setPending={setPending}
            disabled={off}
            placeholder={`Message ${first}… (paste or drop images and files)`}
            label={`Message ${bot.name} in OpenMausBot`}
            onSubmit={() => void submit()}
            imagesRefused={imagesRefused ? (engine?.name ?? 'This engine') : undefined}
            assist={{ scope: 'bot', onCommand }}
          />
        )}
        <button
          type="button"
          className="btn w-full justify-center !text-xs"
          disabled={findFirst ? busy || off : sendDisabled}
          onClick={() => submit()}
          data-testid="live-send"
        >
          {sending ? (
            'Sending…'
          ) : findFirst ? (
            <>
              <Play size={12} /> Resume to find {bot.name}&apos;s OpenMausBot
            </>
          ) : (
            <>
              <Send size={12} /> Send to OpenMausBot
            </>
          )}
        </button>
        {cmdNote && (
          <p className="mt-1 font-mono text-[10px] text-stone-700" role="status" data-testid="command-output">
            {cmdNote}
          </p>
        )}
        {promptError && (
          <p
            className="mt-1 text-[10px] font-bold text-rose-700"
            role="alert"
            data-testid="live-prompt-error"
          >
            {promptError}
          </p>
        )}
        {status && !status.send.enabled && <Note>{status.send.reason ?? 'Sending is off.'}</Note>}
      </div>
    </div>
  );
}

function Note({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p className="my-6 text-center text-[11px] text-stone-500" data-testid={testId}>
      {children}
    </p>
  );
}
