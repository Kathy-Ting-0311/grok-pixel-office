import { baseRoster as roster } from '../../shared/roster';
import type { BotEvent } from '../../shared/types';
import type { Store } from './db';
import { LocalCacheProvider, type LocalCacheStatus } from './localCache';

/**
 * Event sources for the office. Live OpenMausBot messages are broadcast without storing them; the optional
 * local event folder (JSONL you control) is stored and broadcast. There is no simulated or demo source.
 */
export type SourcesStatus = {
  localCache: LocalCacheStatus;
  storedEvents: number;
};

export class ProviderManager {
  readonly local: LocalCacheProvider;
  private listeners = new Set<(e: BotEvent) => void>();

  constructor(private readonly store: Store) {
    this.local = new LocalCacheProvider(new Set(roster.map((b) => b.id)), (e) => this.publish(e));
  }

  subscribe(fn: (e: BotEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Broadcast WITHOUT storing (OpenMausBot Live Control: live messages are not persisted). */
  broadcast(e: BotEvent) {
    for (const l of this.listeners) l(e);
  }

  /** Persist + broadcast. Returns false for duplicates. */
  publish(e: BotEvent) {
    if (!this.store.addEvent(e)) return false;
    for (const l of this.listeners) l(e);
    return true;
  }

  async setLocalCache(dir: string | null) {
    if (!dir) {
      this.local.stop();
      this.store.setState('source:local', null);
      return;
    }
    const authorizedAt = new Date().toISOString();
    await this.local.start(dir, authorizedAt);
    this.store.setState('source:local', { dir, authorizedAt });
  }

  status(): SourcesStatus {
    return { localCache: this.local.status, storedEvents: this.store.count() };
  }

  async restore(defaults: { cacheDir?: string } = {}) {
    const local = this.store.getState<{ dir: string } | null>('source:local');
    const dir = defaults.cacheDir ?? local?.dir;
    if (dir)
      await this.setLocalCache(dir).catch(
        (err) =>
          (this.local.status = {
            ...this.local.status,
            state: 'error',
            dir,
            lastError: String(err?.message ?? err),
          }),
      );
  }

  stop() {
    this.local.stop();
  }
}
