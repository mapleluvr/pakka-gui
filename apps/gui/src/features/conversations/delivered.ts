import type { PocketContentChunk } from "@pakka/protocol/pocket";

// Shared pressure across readers. The pool holds only release handles, not a
// cross-reader lookup. Each entry is owned by one authorized disclosure.
const held = new Map<() => void, number>();
let used = 0;
function reserve(size: number, evict: () => void) {
  const release = () => {
    if (!held.delete(release)) return;
    used -= size;
    evict();
  };
  held.set(release, size);
  used += size;
  while (held.size > 256 || used > 8 * 1024 * 1024) held.keys().next().value?.();
  return release;
}
export function delivered() {
  let bodies: ReadonlyMap<string, string> = new Map();
  const chunks = new Map<string, PocketContentChunk>();
  const handles = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };
  function remember(key: string, text: string, chunk?: PocketContentChunk) {
    const size = 2 * (key.length + text.length);
    if (size > 512 * 1024) return;
    handles.get(key)?.();
    if (chunk) chunks.set(key, chunk);
    else bodies = new Map(bodies).set(key, text);
    handles.set(
      key,
      reserve(size, () => {
        handles.delete(key);
        if (chunks.delete(key)) return;
        const next = new Map(bodies);
        next.delete(key);
        bodies = next;
        notify();
      }),
    );
    if (!chunk) notify();
  }
  return {
    dispose() {
      listeners.clear();
      for (const release of handles.values()) release();
    },
    get: () => bodies,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    register(key: string, text: string) {
      if (bodies.get(key) !== text) remember(key, text);
    },
    chunk: (key: string, offset: number) => chunks.get(offset + ":" + key),
    store(key: string, chunk: PocketContentChunk) {
      remember(chunk.offset + ":" + key, chunk.text, chunk);
    },
  };
}
