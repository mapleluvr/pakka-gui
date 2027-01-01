import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { UiContext } from "@pakka/gui-sdk";
import type { AgentRef } from "@pakka/client/pocket";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { DraftBuffer } from "../fleet/drafts.js";
import { createJournal, targetKey } from "./journal.js";
import { registryFor, type Editor } from "./registry.js";

const empty = () => undefined;
const inert = () => () => {};
export function useMaterialDraft(
  connection: PakkaConnection,
  ui: UiContext,
  target: AgentRef,
  buffer: DraftBuffer,
  title: string,
) {
  const hub = registryFor(connection);
  const { sources } = useSyncExternalStore(hub.subscribe, hub.getSnapshot);
  const [mounted, setMounted] = useState<{ editor: Editor; owner: typeof hub }>();
  const version = targetKey(target);
  const node = connection.nodeId ?? connection.origin;
  useLayoutEffect(() => {
    if (!node || !ui.subscribeLocation) return;
    const end = new AbortController();
    const signal = AbortSignal.any([
      ui.signal,
      connection.operationSignal ?? connection.signal,
      end.signal,
    ]);
    if (signal.aborted) return;
    const identity = { node, actor: connection.person.id, target };
    const live = () => !signal.aborted;
    const store = {
      getItem: (key: string) => localStorage.getItem(key),
      setItem: (key: string, text: string) => localStorage.setItem(key, text),
    };
    // Even after a service downgrade, keep the local receipt and the text-only Send interlock.
    const journal = createJournal({
      identity,
      buffer,
      live,
      storage: store,
      locks: navigator.locks,
    });
    const editor = { target, title, ui, journal, host: hub.host, signal };
    const external = (event: StorageEvent) => {
      if (event.key === journal.key || event.key === null) journal.refresh();
    };
    window.addEventListener("storage", external, { signal });
    window.addEventListener("pageshow", journal.refresh, { signal });
    signal.addEventListener("abort", journal.dispose, { once: true });
    hub.addEditor(editor);
    setMounted({ editor, owner: hub });
    return () => end.abort();
  }, [ui, connection, version, node, hub, buffer]);
  const editor =
    mounted?.owner === hub &&
    targetKey(mounted.editor.target) === version &&
    !mounted.editor.signal.aborted
      ? mounted.editor
      : undefined;
  useLayoutEffect(() => {
    if (editor) editor.title = title;
  }, [editor, title]);
  const journal = editor?.journal;
  const current = useSyncExternalStore(journal?.subscribe ?? inert, journal?.getSnapshot ?? empty);
  const menu =
    editor && hub.host.client
      ? sources.map((source) => ({
          label: "从" + source.title + "取材",
          description: "预览后再加入本对话的草稿",
          isDisabled: !navigator.locks || current?.fault || current?.conflict,
          onClick: () =>
            void hub
              .pick(editor, source)
              .catch(() =>
                ui.notice({ tone: "warning", message: "草稿已变化，请先核对本机材料。" }),
              ),
        }))
      : [];
  return { editor, menu, current, blocked: () => !!journal?.blocksSend() };
}
