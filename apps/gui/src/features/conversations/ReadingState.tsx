import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useSyncExternalStore,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { delivered as answerSources } from "./delivered.js";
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
const empty = answerSources();
type ReadingScope = ReadingMemory & {
  sources: ReturnType<typeof answerSources>;
  withdraw?: () => void;
  original: string | null;
  setOriginal: Dispatch<SetStateAction<string | null>>;
  controls: HTMLElement | null;
};
const ReadingContext = createContext<ReadingScope | null>(null);
export const BodySettled = createContext<(() => void) | null>(null);

/** One disclosure: remote I/O can stop without releasing the reading window. */
export function ReadingState({
  children,
  controls = null,
  followRevision = 0,
  withdraw,
  paused = false,
  synced,
}: {
  children: ReactNode;
  controls?: HTMLElement | null;
  followRevision?: number;
  withdraw?: () => void;
  paused?: boolean;
  synced?: number;
}) {
  const [memory] = useState<ReadingMemory>(() => ({
    open: new Map(),
    originals: new Map(),
  }));
  const [sources] = useState(answerSources);
  useLayoutEffect(() => () => sources.dispose(), [sources]);
  const [original, setOriginal] = useState<string | null>(null);
  useEffect(() => {
    if (followRevision > 0) setOriginal(null);
  }, [followRevision]);
  const scope = useMemo(
    () => ({ ...memory, original, setOriginal, controls, withdraw, sources }),
    [memory, original, controls, withdraw, sources],
  );
  return (
    <StaleContext.Provider value={paused ? (synced ?? 0) : null}>
      <ReadingContext.Provider value={scope}>{children}</ReadingContext.Provider>
    </StaleContext.Provider>
  );
}
const StaleContext = createContext<number | null>(null);
export function useLastSync() {
  return useContext(StaleContext);
}
export function useRegisterSource() {
  return useContext(ReadingContext)?.sources.register;
}
export function useDelivered() {
  return useContext(ReadingContext)?.sources;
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
    () =>
      memory?.open.get(key) ??
      items?.some((item) =>
        key.startsWith("activity/")
          ? memory?.open.get("activity/" + item.key)
          : memory?.open.get(item.key),
      ) ??
      false,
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
