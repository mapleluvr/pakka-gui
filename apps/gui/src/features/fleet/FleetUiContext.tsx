import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { viewHref } from "../../host/links.js";
import { conversationResource } from "../../integrations/pakka/resources.js";
import { useFleet, type FleetNodeView } from "./FleetContext.js";

export type FleetOverlayKind =
  | "roster"
  | "pair"
  | "modpack"
  | "inbox"
  | "share"
  | "local"
  | "management"
  | null;

export interface FleetJumpTarget {
  readonly nodeId: string;
  readonly sessionId?: string;
  readonly conversationId?: string;
}

export interface FleetJumpOptions {
  readonly expectedSelectionEpoch?: number;
}

export interface GuardedJumpAuthority {
  getSnapshot(): {
    readonly activeNodeId: string | null;
    readonly activeConnection: {
      readonly nodeId?: string;
      readonly signal: AbortSignal;
    } | null;
  };
  selectionEpoch(): number;
  selectNode(nodeId: string): Promise<boolean>;
  getHash(): string;
  setHash(href: string): void;
  onBeforeNavigate?(): void;
}

export function createNodeJumpCoordinator(authority: GuardedJumpAuthority) {
  let jumpSequence = 0;

  return {
    async jumpToNodeConversation(
      target: FleetJumpTarget,
      options?: FleetJumpOptions,
    ): Promise<boolean> {
      if (
        options?.expectedSelectionEpoch !== undefined &&
        authority.selectionEpoch() !== options.expectedSelectionEpoch
      ) {
        return false;
      }

      const myJump = ++jumpSequence;
      authority.onBeforeNavigate?.();

      const liveBefore = authority.getSnapshot();
      const alreadyBound =
        liveBefore.activeNodeId === target.nodeId &&
        liveBefore.activeConnection !== null &&
        liveBefore.activeConnection.nodeId === target.nodeId &&
        !liveBefore.activeConnection.signal.aborted;

      if (!alreadyBound) {
        const ok = await authority.selectNode(target.nodeId);
        if (!ok) return false;
      }

      // Synchronous post-await identity re-verification (#4560, #4674):
      // abort stale navigation if another jump started or if active node moved away.
      if (myJump !== jumpSequence) {
        return false;
      }
      const liveAfter = authority.getSnapshot();
      if (
        liveAfter.activeNodeId !== target.nodeId ||
        liveAfter.activeConnection === null ||
        liveAfter.activeConnection.nodeId !== target.nodeId ||
        liveAfter.activeConnection.signal.aborted
      ) {
        return false;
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

      if (authority.getHash() !== href) {
        authority.setHash(href);
      }
      return true;
    },
  };
}

interface FleetUiValue {
  readonly overlay: FleetOverlayKind;
  readonly localProfileId: string | null;
  readonly managementNodeId: string | null;
  openOverlay(kind: Exclude<FleetOverlayKind, null>, profileId?: string): void;
  closeOverlay(): void;
  jumpToNodeConversation(target: FleetJumpTarget, options?: FleetJumpOptions): Promise<boolean>;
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
  const [localProfileId, setLocalProfileId] = useState<string | null>(null);
  const [managementNodeId, setManagementNodeId] = useState<string | null>(null);

  const openOverlay = useCallback((kind: Exclude<FleetOverlayKind, null>, profileId?: string) => {
    setLocalProfileId(kind === "local" ? (profileId ?? null) : null);
    setManagementNodeId(kind === "management" ? (profileId ?? null) : null);
    setOverlay(kind);
  }, []);

  const closeOverlay = useCallback(() => {
    setOverlay(null);
  }, []);

  const coordinator = useMemo(
    () =>
      createNodeJumpCoordinator({
        getSnapshot: fleet.getSnapshot,
        selectionEpoch: fleet.selectionEpoch,
        selectNode: fleet.selectNode,
        getHash: () => location.hash,
        setHash: (href: string) => {
          location.hash = href;
        },
        onBeforeNavigate: () => {
          setOverlay(null);
        },
      }),
    [fleet.getSnapshot, fleet.selectionEpoch, fleet.selectNode],
  );

  const jumpToNodeConversation = useCallback(
    (target: FleetJumpTarget, options?: FleetJumpOptions) =>
      coordinator.jumpToNodeConversation(target, options),
    [coordinator],
  );

  return (
    <FleetUiContext.Provider
      value={{
        overlay,
        localProfileId,
        managementNodeId,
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
  const ctx = useContext(FleetUiContext);
  if (!ctx) throw Error("FleetUiProvider 缺失。");
  return ctx;
}
