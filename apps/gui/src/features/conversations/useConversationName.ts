import { deniedColumn } from "../../integrations/pakka/directory.js";
import { workspaceOwner } from "../../integrations/pakka/workspace.js";
import { useEffect, useState } from "react";
import type { UiContext } from "@pakka/webui-sdk";
import type { ConversationReference } from "@pakka/protocol/webui";
import { requestSignal, type PakkaConnection } from "../../integrations/pakka/connection.js";

/** Names come from the current authorized loaded list; a saved reference stays explicit. */
export function useConversationName(
  ui: UiContext,
  connection: PakkaConnection,
  reference: ConversationReference,
  loaded: boolean,
  revision: number,
) {
  const [value, save] = useState<{ key: string; name: string | null }>();
  const key = JSON.stringify([workspaceOwner(connection), reference]);
  const setName = (name: string | null) => save({ key, name });
  useEffect(() => {
    if (!loaded) {
      setName(null);
      return;
    }
    if (connection.operationSignal?.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    void connection.workbench
      .request({ op: "list" }, { signal })
      .then((result) => {
        if (signal.aborted || result.kind !== "list") return;
        const row = (result.navigation ?? []).find(
          (item) =>
            item.ref.sessionId === reference.sessionId &&
            item.ref.conversationId === reference.conversationId,
        );
        setName(row?.name ?? null);
      })
      .catch((reason) => {
        if (!signal.aborted && deniedColumn(reason)) setName(null);
      });
    return () => controller.abort();
  }, [ui, connection, reference.sessionId, reference.conversationId, loaded, revision]);
  return loaded && value?.key === key ? value.name : null;
}
