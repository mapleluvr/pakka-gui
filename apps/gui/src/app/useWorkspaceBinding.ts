import { createContext, useLayoutEffect, useMemo, useRef } from "react";
import { detachedWorkspace, workspaceOwner } from "../integrations/pakka/workspace.js";
import type { PakkaConnection } from "../integrations/pakka/connection.js";
import type { PakkaExtensions } from "../integrations/pakka/extensions.js";
import type { FleetNodeView } from "../features/fleet/fleet-store.js";

export const BuiltinWorkspace = createContext<{
  connection: PakkaConnection | null;
  extensions?: PakkaExtensions;
  reconnect?: () => void;
} | null>(null);

// Only a transient transport loss keeps a workspace mounted. A new login
// challenge, explicit logout or a different owner retires the publication.
export function useWorkspaceBinding(
  current: PakkaConnection | null,
  cookie: boolean,
  retaining: boolean,
  node?: FleetNodeView,
) {
  const saved = useRef<PakkaConnection | null>(null);
  const local = useMemo(() => (current ? detachedWorkspace(current) : null), [current]);
  const before = saved.current;
  const keep =
    before &&
    (cookie
      ? retaining && !before.nodeId
      : node &&
        node.nodeId === before.nodeId &&
        node.pinnedFingerprint === before.fingerprint &&
        ["connecting", "reconnecting", "offline"].includes(node.status));
  const connection = current ?? (keep ? before : null);
  const owner = connection && workspaceOwner(connection);
  useLayoutEffect(() => {
    saved.current = local ?? (keep ? before : null);
  }, [local, keep, before]);
  return { connection, owner };
}
