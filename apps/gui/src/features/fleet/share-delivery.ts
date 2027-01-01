import type { WorkspaceStore } from "@pakka/gui-fleet";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { pairedDraftNode } from "../../integrations/pakka/workspace.js";
import { deliverSharedDraft } from "./drafts.js";
import type { FleetJumpOptions, FleetJumpTarget } from "./FleetUiContext.js";

export class ShareDeliveryError extends Error {}

export interface ShareDeliveryAuthority {
  readonly workspaces: WorkspaceStore;
  getSnapshot(): {
    readonly activeNodeId: string | null;
    readonly activeConnection: Pick<
      PakkaConnection,
      "nodeId" | "fingerprint" | "person" | "signal" | "workbench"
    > | null;
  };
  selectionEpoch(): number;
  selectNode(nodeId: string): Promise<boolean>;
  ackShareItem(shareId: string): Promise<void>;
  jumpToNodeConversation(target: FleetJumpTarget, options?: FleetJumpOptions): Promise<boolean>;
}

export interface ShareDeliveryInput {
  readonly text: string;
  readonly targetNodeId: string;
  readonly selectedConvKey: string;
  readonly activeShareId: string | null;
}

export interface ShareDeliveryOutcome {
  readonly deliveredDraft: string;
  readonly acknowledged: boolean;
  readonly navigated: boolean;
}

export async function executeShareDelivery(
  authority: ShareDeliveryAuthority,
  input: ShareDeliveryInput,
): Promise<ShareDeliveryOutcome> {
  const text = input.text.trim();
  if (!text) {
    throw new ShareDeliveryError("投递内容不能为空。");
  }

  const initialSnap = authority.getSnapshot();
  const chosenNodeId = input.targetNodeId || initialSnap.activeNodeId || "";
  if (!chosenNodeId) {
    throw new ShareDeliveryError("请先配对并选择目标 Pakka 主机。");
  }

  const alreadyConnected =
    initialSnap.activeNodeId === chosenNodeId &&
    initialSnap.activeConnection !== null &&
    initialSnap.activeConnection.nodeId === chosenNodeId &&
    !initialSnap.activeConnection.signal.aborted;

  if (!alreadyConnected) {
    const ok = await authority.selectNode(chosenNodeId);
    if (!ok) {
      throw new ShareDeliveryError("目标主机当前不可达，请检查节点状态。");
    }
  }

  const lockedEpoch = authority.selectionEpoch();
  const boundSnap = authority.getSnapshot();
  const conn = boundSnap.activeConnection;
  if (
    boundSnap.activeNodeId !== chosenNodeId ||
    !conn ||
    conn.nodeId !== chosenNodeId ||
    conn.signal.aborted
  ) {
    throw new ShareDeliveryError("目标主机连接在切换期间发生变化，请重试。");
  }

  let sessionId = "";
  let conversationId = "";
  if (input.selectedConvKey.includes("::")) {
    const [sId, cId] = input.selectedConvKey.split("::");
    sessionId = sId ?? "";
    conversationId = cId ?? "";
  } else {
    const list = await conn.workbench.request({ op: "list" }).catch(() => {
      throw new ShareDeliveryError(
        "未写入草稿。请连接目标主机并重新读取对话列表，再选择投递目标。",
      );
    });
    if (
      authority.selectionEpoch() !== lockedEpoch ||
      authority.getSnapshot().activeNodeId !== chosenNodeId
    ) {
      throw new ShareDeliveryError("目标主机在读取对话列表期间已切换，已取消投递。");
    }
    if (list.kind === "list") {
      const first = (list.navigation ?? []).find((r) => !r.archived);
      if (first) {
        sessionId = first.ref.sessionId;
        conversationId = first.ref.conversationId;
      }
    }
  }

  if (!sessionId || !conversationId) {
    throw new ShareDeliveryError("目标主机暂无可投递的已打开对话，请先进入工作台创建对话。");
  }

  // Re-verify live node binding right before mutating WorkspaceStore and acknowledging share.
  const preCommitSnap = authority.getSnapshot();
  if (
    authority.selectionEpoch() !== lockedEpoch ||
    preCommitSnap.activeNodeId !== chosenNodeId ||
    preCommitSnap.activeConnection?.nodeId !== chosenNodeId ||
    conn.signal.aborted ||
    preCommitSnap.activeConnection.person.id !== conn.person.id ||
    preCommitSnap.activeConnection.fingerprint !== conn.fingerprint
  ) {
    throw new ShareDeliveryError("目标主机在确认前已切换，请重新核对目标后投递。");
  }

  // 1. Update WorkspaceStore AND synchronously notify any mounted ScopedComposer FIRST.
  const deliveredDraft = deliverSharedDraft(
    authority.workspaces,
    {
      nodeId: pairedDraftNode(chosenNodeId, conn.fingerprint),
      personId: conn.person.id,
      sessionId,
      conversationId,
    },
    text,
  );

  // 2. Acknowledge native share queue item only after draft delivery is durably applied.
  let acknowledged = false;
  if (input.activeShareId) {
    try {
      await authority.ackShareItem(input.activeShareId);
    } catch {
      throw new ShareDeliveryError(
        "已写入目标对话草稿，分享队列是否已更新尚未确认。请先查看原草稿，避免重复投递。",
      );
    }
    acknowledged = true;
  }

  // 3. Guarded navigation: if active node moved away while awaiting ackShareItem,
  // expectedSelectionEpoch cancels stale hash mutation so Node B never receives Node A's route.
  const navigated = await authority
    .jumpToNodeConversation(
      {
        nodeId: chosenNodeId,
        sessionId,
        conversationId,
      },
      { expectedSelectionEpoch: lockedEpoch },
    )
    .catch(() => false);

  return { deliveredDraft, acknowledged, navigated };
}
