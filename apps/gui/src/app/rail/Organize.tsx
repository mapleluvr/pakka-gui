import { useState } from "react";
import type { PocketNavigationAction } from "@pakka/protocol/pocket";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { useWorkspaceChange } from "../../integrations/pakka/useWorkspaceChange.js";
import { RailDialog } from "./Controls.js";
import type { Directory, Entry, WorkGroups } from "./catalog.js";
export function FolderEditor({
  entry,
  connection,
  directory,
  close,
}: {
  entry: Entry;
  connection: PakkaConnection;
  directory: Directory;
  close(): void;
}) {
  const change = useWorkspaceChange(connection, connection, "sidebar-folders");
  const [name, setName] = useState(""),
    [message, tell] = useState("");
  const busy = change.busy || !!change.pending,
    folders = directory.personal?.folders ?? [],
    resourceId = entry.row?.resourceId;
  async function save(
    action: PocketNavigationAction,
    version = directory.personal?.version,
  ) {
    if (version === undefined || !resourceId) return;
    return change.run(
      {
        op: "navigation.update",
        input: {
          expectedVersion: version,
          requestId: crypto.randomUUID(),
          action,
        },
      },
      { conversationName: entry.title },
    );
  }
  async function move(folderId: string | null, version?: number) {
    if (!resourceId) return;
    const done = await save({ kind: "assign", resourceId, folderId }, version);
    if (done && !connection.signal.aborted) close();
  }
  return (
    <RailDialog label="移入个人文件夹" close={close}>
      <p>{entry.title}</p>
      {change.error && <p role="alert">{change.error}</p>}
      {message && <p role="status">{message}</p>}
      {change.pending && (
        <button
          disabled={change.busy || change.pending === "unreadable"}
          onClick={async () => {
            if (await change.run()) tell("已确认原操作，请核对当前文件夹。");
          }}
        >
          查看原操作结果
        </button>
      )}
      <div className="rail-options">
        {[{ id: "", name: "未分类" }, ...folders].map((f) => (
          <button
            key={f.id}
            disabled={busy || !directory.personal}
            aria-pressed={
              (directory.personal?.assignments[resourceId ?? ""] ?? "") === f.id
            }
            onClick={() => void move(f.id || null)}
          >
            {f.name}
          </button>
        ))}
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const n = name.trim();
          if (busy || !n) return;
          if (folders.some((f) => f.name === n)) {
            tell("已有同名文件夹，请直接选择。");
            return;
          }
          const result = await save({ kind: "folder.create", name: n });
          if (
            result?.result.kind === "navigation.updated" &&
            result.result.receipt.folderId &&
            !connection.signal.aborted
          ) {
            tell("已创建文件夹。");
            await move(
              result.result.receipt.folderId,
              result.result.receipt.version,
            );
          }
        }}
      >
        <label>
          新文件夹名称
          <input
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button disabled={busy || !name.trim() || !directory.personal}>
          新建并移入
        </button>
      </form>
    </RailDialog>
  );
}
export function GroupEditor({
  entry,
  work,
  current,
  apply,
  close,
}: {
  entry: Entry;
  work: WorkGroups;
  current?: string;
  apply(name: string | null): void;
  close(): void;
}) {
  const [value, setValue] = useState(""),
    [error, tell] = useState("");
  return (
    <RailDialog label="整理工作分组" close={close}>
      <p>{entry.title}</p>
      <div className="rail-options">
        {work.names.map((n) => (
          <button key={n} aria-pressed={current === n} onClick={() => apply(n)}>
            {n}
          </button>
        ))}
        <button aria-pressed={!current} onClick={() => apply(null)}>
          自动归类
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const n = value.trim();
          if (!n) return;
          if (work.names.includes(n)) {
            tell("已有同名分组，请直接选择。");
            return;
          }
          if (work.names.length >= 64) {
            tell("工作分组已达到上限。");
            return;
          }
          apply(n);
        }}
      >
        <label>
          新工作分组
          <input
            value={value}
            maxLength={64}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <button disabled={!value.trim()}>新建并移入</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </RailDialog>
  );
}
