export interface PooledDocSession {
  hasLocalChanges(): boolean;
  isLocked(): boolean;
  watch(listener: () => void): () => void;
  destroy(): void;
}

export interface UnloadEvent {
  preventDefault(): void;
}

export interface UnloadTarget {
  addEventListener(type: 'beforeunload', listener: (event: UnloadEvent) => void): void;
  removeEventListener(type: 'beforeunload', listener: (event: UnloadEvent) => void): void;
}

export interface DocSessionPoolOptions {
  unloadTarget: () => UnloadTarget | null;
}

export interface DocSessionPool<S extends PooledDocSession> {
  acquire(key: string, open: () => S): S;
  release(session: S): void;
  closeAll(): void;
  size(): number;
}

interface Entry<S> {
  readonly key: string;
  readonly session: S;
  holders: number;
  readonly unwatch: () => void;
}

export function createDocSessionPool<S extends PooledDocSession>(options: DocSessionPoolOptions): DocSessionPool<S> {
  const entries = new Map<string, Entry<S>>();
  let unload: { target: UnloadTarget } | null = null;

  const onBeforeUnload = (event: UnloadEvent): void => {
    event.preventDefault();
  };

  function refreshUnload(): void {
    const needed = [...entries.values()].some((entry) => entry.session.hasLocalChanges() && !entry.session.isLocked());
    if (needed && unload === null) {
      const target = options.unloadTarget();
      if (target === null) return;
      target.addEventListener('beforeunload', onBeforeUnload);
      unload = { target };
    } else if (!needed && unload !== null) {
      unload.target.removeEventListener('beforeunload', onBeforeUnload);
      unload = null;
    }
  }

  function close(entry: Entry<S>): void {
    entries.delete(entry.key);
    entry.unwatch();
    entry.session.destroy();
  }

  function settle(entry: Entry<S>): void {
    if (entries.get(entry.key) !== entry) return;
    if (entry.holders === 0 && (entry.session.isLocked() || !entry.session.hasLocalChanges())) close(entry);
    refreshUnload();
  }

  return {
    acquire: (key, open) => {
      const existing = entries.get(key);
      if (existing !== undefined) {
        existing.holders += 1;
        return existing.session;
      }
      const session = open();
      const entry: Entry<S> = {
        key,
        session,
        holders: 1,
        unwatch: session.watch(() => {
          settle(entry);
        }),
      };
      entries.set(key, entry);
      refreshUnload();
      return session;
    },
    release: (session) => {
      const entry = [...entries.values()].find((candidate) => candidate.session === session);
      if (entry === undefined || entry.holders === 0) return;
      entry.holders -= 1;
      if (entry.holders > 0) return;
      queueMicrotask(() => {
        settle(entry);
      });
    },
    closeAll: () => {
      for (const entry of [...entries.values()]) close(entry);
      refreshUnload();
    },
    size: () => entries.size,
  };
}
