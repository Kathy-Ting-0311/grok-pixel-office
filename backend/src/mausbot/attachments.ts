import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACT_LIMITS, attachmentTag, isRaster } from '../../../shared/artifacts';
import { isArtifactId, type ArtifactStore } from '../artifacts';
import type { MausbotAdapter } from './adapter';
import { SEND_MAX_CHARS } from './cli';

/**
 * Turns a chat message with office artifacts into the message OpenMausBot reads: the text followed by
 * `<attached-image|file path="…" name="…" />` tags (the same tags its desktop app writes). The bot's engine
 * opens the file from the office workspace on this computer. Images go only to an engine that reports
 * `capabilities.images`; everything is refused before anything is sent, so a refusal never half-sends.
 */
export type Prepared = { file: string; cleanup: () => void };

export async function prepareMessage(
  live: MausbotAdapter,
  artifacts: ArtifactStore,
  botId: string,
  text: string,
  ids: unknown,
): Promise<{ ok: true; prepared: Prepared } | { ok: false; error: string }> {
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, error: 'No files were attached.' };
  if (ids.length > ARTIFACT_LIMITS.perMessage)
    return { ok: false, error: `Attach at most ${ARTIFACT_LIMITS.perMessage} files per message.` };
  if (text.length > SEND_MAX_CHARS)
    return { ok: false, error: `Message must be at most ${SEND_MAX_CHARS} characters.` };
  const unique = [...new Set(ids)];
  const files: { kind: 'image' | 'file'; path: string; name: string }[] = [];
  for (const id of unique) {
    const a = isArtifactId(id) ? artifacts.get(id) : undefined;
    const path = a && artifacts.filePath(a.id);
    if (!a || !path) return { ok: false, error: 'An attached file is no longer available.' };
    files.push({ kind: isRaster(a.name) ? 'image' : 'file', path, name: a.name });
  }
  if (files.some((f) => f.kind === 'image')) {
    const model = live.modelOf(botId);
    if (model) {
      const catalog = await live.modelCatalog();
      const engine = catalog.engines.find((e) => e.id === model.engine);
      if (engine?.images === false)
        return {
          ok: false,
          error: `${engine.name} does not accept images in OpenMausBot. Switch this bot to a model that does, or remove the image.`,
        };
    }
  }
  const dir = artifacts.tempDir('send');
  const file = join(dir, 'message.txt');
  const body = [text.trim(), files.map((f) => attachmentTag(f.kind, f.path, f.name)).join('\n')]
    .filter(Boolean)
    .join('\n\n');
  writeFileSync(file, body, { mode: 0o600 });
  return { ok: true, prepared: { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) } };
}
