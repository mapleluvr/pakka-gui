export type WorkspaceEntryState = {
  title: string;
  description: string;
  action: "clear" | "session" | "conversation" | null;
  showSources: boolean;
};

/** Choose a usable next step from the directory's current, authorized snapshot. */
export function workspaceEntryState(input: {
  filtered: boolean;
  canCreate: boolean;
  readyCount: number;
  unavailableCount: number;
  selectedName?: string;
}): WorkspaceEntryState {
  if (input.filtered)
    return {
      title: "没有匹配的对话",
      description: "试试其他名称，或清除筛选。",
      action: "clear",
      showSources: false,
    };
  if (!input.canCreate)
    return {
      title: "暂无可查看的对话",
      description: "当前账号没有创建权限。可以查看已授权的 Session 来源，或联系管理员。",
      action: null,
      showSources: true,
    };
  if (input.readyCount === 0)
    return {
      title: input.unavailableCount ? "先打开一个 Session" : "从一个 Session 开始",
      description: input.unavailableCount
        ? "已有 Session 尚未加载。查看来源并重新打开，或创建新的 Session。"
        : "Session 保存独立的工作目录与对话历史。创建后，即可在其中开始对话。",
      action: "session",
      showSources: input.unavailableCount > 0,
    };
  return {
    title: input.selectedName ? `在“${input.selectedName}”中开始对话` : "从一个对话开始",
    description: "对话属于所选 Session。创建后，可以在这里查找与整理。",
    action: "conversation",
    showSources: input.unavailableCount > 0,
  };
}
