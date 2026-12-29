import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { SearchCursor } from "../../integrations/pakka/content.js";

export type ReadingAnchor = { index: number; offset: number };
export type OriginalPosition = {
  offset: number;
  back: number[];
  query: string;
  cursor: { query: string; value: SearchCursor };
  scroll: number;
  anchor: ReadingAnchor | null;
};
const freshPosition = (): OriginalPosition => ({
  offset: 0,
  back: [],
  query: "",
  cursor: { query: "", value: { offset: 0, index: 0 } },
  scroll: 0,
  anchor: null,
});
type ReadingMemory = {
  open: Map<string, boolean>;
  originals: Map<string, OriginalPosition>;
};
// Only mounted, successfully hydrated sources participate in local lookup.
// Removing a row also removes its lookup; never populate the disclosure memory.
function answerSources() {
  let sources: ReadonlyMap<string, string> = new Map();
  const listeners = new Set<() => void>();
  function change(key: string, body?: string) {
    const next = new Map(sources);
    if (body === undefined) next.delete(key);
    else next.set(key, body);
    sources = next;
    for (const notify of listeners) notify();
  }
  return {
    get: () => sources,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    register(key: string, body: string) {
      change(key, body);
      return () => change(key);
    },
  };
}
const empty = answerSources();
type ReadingScope = ReadingMemory & {
  sources: ReturnType<typeof answerSources>;
  withdraw?: () => void;
  original: string | null;
  setOriginal: Dispatch<SetStateAction<string | null>>;
  controls: HTMLElement | null;
};
const ReadingContext = createContext<ReadingScope | null>(null);

/** View-local control positions only. Body bytes never enter storage or this retained map. */
export function ReadingState({
  children,
  controls = null,
  followRevision = 0,
  withdraw,
}: {
  children: ReactNode;
  controls?: HTMLElement | null;
  followRevision?: number;
  withdraw?: () => void;
}) {
  const [memory] = useState<ReadingMemory>(() => ({
    open: new Map(),
    originals: new Map(),
  }));
  const [sources] = useState(answerSources);
  const [original, setOriginal] = useState<string | null>(null);
  useEffect(() => {
    if (followRevision > 0) setOriginal(null);
  }, [followRevision]);
  const scope = useMemo(
    () => ({ ...memory, original, setOriginal, controls, withdraw, sources }),
    [memory, original, controls, withdraw, sources],
  );
  return <ReadingContext.Provider value={scope}>{children}</ReadingContext.Provider>;
}
export function useRegisterSource() {
  return useContext(ReadingContext)?.sources.register;
}
export function useMountedSources(open: boolean) {
  const scope = useContext(ReadingContext);
  const sources = open && scope ? scope.sources : empty;
  return useSyncExternalStore(sources.subscribe, sources.get);
}
export function useWithdraw() {
  return useContext(ReadingContext)?.withdraw;
}
export function useReadingControls() {
  return useContext(ReadingContext)?.controls ?? null;
}
export function useOriginalDisclosure(key: string) {
  const scope = useContext(ReadingContext);
  const [local, setLocal] = useState(false);
  return [
    scope ? scope.original === key : local,
    (value: boolean) => {
      if (scope) scope.setOriginal((current) => (value ? key : current === key ? null : current));
      else setLocal(value);
    },
  ] as const;
}
function trim<T>(map: Map<string, T>) {
  while (map.size > 256) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
}
export function useDisclosure(key: string, items?: readonly { key: string }[]) {
  const memory = useContext(ReadingContext);
  // When a live update forms a new group around an already-open record,
  // reveal that record; an explicit choice for the group still takes priority.
  const [open, setOpen] = useState(
    () => memory?.open.get(key) ?? items?.some((item) => memory?.open.get(item.key)) ?? false,
  );
  return [
    open,
    (value: boolean) => {
      if (memory) {
        memory.open.set(key, value);
        trim(memory.open);
      }
      setOpen(value);
    },
  ] as const;
}
export function useOriginalPosition(key: string) {
  const memory = useContext(ReadingContext);
  const [position] = useState(() => {
    const saved = memory?.originals.get(key) ?? freshPosition();
    if (memory) {
      memory.originals.set(key, saved);
      trim(memory.originals);
    }
    return saved;
  });
  return position;
}
