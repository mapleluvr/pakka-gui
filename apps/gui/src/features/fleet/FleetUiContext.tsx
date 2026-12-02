import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { viewHref } from "../../host/links.js";
import { conversationResource } from "../../integrations/pakka/resources.js";
import { useFleet, type FleetNodeView } from "./FleetContext.js";

export type FleetOverlayKind = "roster" | "pair" | "modpack" | "inbox" | "share" | null;

export interface FleetJumpTarget {
  readonly nodeId: string;
  readonly sessionId?: string;
  readonly conversationId?: string;
}

interface FleetUiValue {
  readonly overlay: FleetOverlayKind;
  openOverlay(kind: Exclude<FleetOverlayKind, null>): void;
  closeOverlay(): void;
  jumpToNodeConversation(target: FleetJumpTarget): Promise<void>;
}

const FleetUiContext = createContext<FleetUiValue | null>(null);

export function nodeHealthTone(node: FleetNodeView): "healthy" | "degraded" | "blocked" | "idle" {
  if (node.status === "tofu-mismatch" || node.status === "auth-expired") return "blocked";
  if (node.status === "connecting" || node.status === "reconnecting") return "degraded";
  if (node.status !== "connected") return "idle";
  const hasDegraded = node.modpack?.negotiation.extensions.some(
    (ext: { verdict: string }) => ext.verdict === "degraded-ui-unsupported",
  );
  return hasDegraded ? "degraded" : "healthy";
}

export function endpointKindLabel(kind: FleetNodeView["endpointKind"]): string {
  if (kind === "local") return "本机";
  if (kind === "lan") return "LAN";
  if (kind === "easytier") return "EasyTier";
  if (kind === "wan") return "远程";
  return "待选路";
}

export function shortNodeBadge(name: string): string {
  const clean = name.trim();
  if (!clean) return "PK";
  const parts = clean.split(/[-_\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${Array.from(parts[0]!)[0] ?? ""}${Array.from(parts[1]!)[0] ?? ""}`.toUpperCase();
  }
  return Array.from(clean).slice(0, 3).join("").toUpperCase();
}

export function FleetUiProvider({ children }: { children: ReactNode }) {
  const fleet = useFleet();
  const [overlay, setOverlay] = useState<FleetOverlayKind>(null);

  const openOverlay = useCallback((kind: Exclude<FleetOverlayKind, null>) => {
    setOverlay(kind);
  }, []);

  const closeOverlay = useCallback(() => {
    setOverlay(null);
  }, []);

  const jumpToNodeConversation = useCallback(
    async (target: FleetJumpTarget) => {
      setOverlay(null);
      if (target.nodeId !== fleet.activeNodeId || !fleet.activeConnection) {
        const ok = await fleet.selectNode(target.nodeId);
        if (!ok) return;
      }
      const href =
        target.sessionId && target.conversationId
          ? viewHref({
              plugin: "conversations",
              view: "history",
              resource: conversationResource({
                sessionId: target.sessionId,
                conversationId: target.conversationId,
              }),
            })
          : viewHref({ plugin: "conversations", view: "workspace" });
      if (location.hash !== href) {
        location.hash = href;
      }
    },
    [fleet],
  );

  return (
    <FleetUiContext.Provider
      value={{
        overlay,
        openOverlay,
        closeOverlay,
        jumpToNodeConversation,
      }}
    >
      {children}
    </FleetUiContext.Provider>
  );
}

export function useFleetUi(): FleetUiValue {
  const value = useContext(FleetUiContext);
  if (!value) {
    return {
      overlay: null,
      openOverlay() {},
      closeOverlay() {},
      async jumpToNodeConversation() {},
    };
  }
  return value;
}
