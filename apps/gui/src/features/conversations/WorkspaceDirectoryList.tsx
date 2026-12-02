import { useId } from "react";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import type {
  PocketNavigation,
  PocketPersonalNavigation,
} from "@pakka/protocol/pocket";
import type { PocketClientResult } from "@pakka/client/pocket";
import { UiIcon } from "../../sdk/icons.js";
import { viewHref } from "../../host/links.js";
import { conversationResource } from "../../integrations/pakka/resources.js";
import type { Editor } from "./WorkspaceEditor.js";

type Sessions = Extract<PocketClientResult, { kind: "sessions" }>;
export function sessionName(id: string, sessions: Sessions | null) {
  const source = sessions?.sessions.find((s) => s.id === id);
  return source
    ? source.name +
        (sessions!.sessions.filter((s) => s.name === source.name).length > 1
          ? ` · ${id.slice(0, 8)}`
          : "")
    : id;
}
export const rowKey = (row: PocketNavigation) =>
  JSON.stringify([row.ref.sessionId, row.ref.conversationId]);
export function WorkspaceDirectoryList({
  rows,
  allRows,
  sessions,
  navigation,
  group,
  collapsed,
  toggle,
  search,
  expanded,
  setExpanded,
  setEditor,
  blocked,
  admin,
  copy,
}: {
  rows: readonly PocketNavigation[];
  allRows: readonly PocketNavigation[];
  sessions: Sessions | null;
  navigation: PocketPersonalNavigation | null;
  group: string;
  collapsed: Set<string>;
  toggle(key: string): void;
  search: string;
  expanded: string | null;
  setExpanded(value: string | null): void;
  setEditor(value: Editor): void;
  blocked: boolean;
  admin: boolean;
  copy(text: string): void;
}) {
  const prefix = useId();
  const groups = new Map<string, { label: string; rows: PocketNavigation[] }>();
  for (const row of rows) {
    const folder = navigation?.assignments[row.resourceId ?? ""] ?? "";
    const key =
      group === "session"
        ? `session:${row.ref.sessionId}`
        : group === "folder"
          ? `folder:${folder}`
          : "all";
    if (!groups.has(key))
      groups.set(key, {
        label:
          group === "session"
            ? `所属 Session：${sessionName(row.ref.sessionId, sessions)}`
            : (navigation?.folders.find((f) => f.id === folder)?.name ??
              "未分类"),
        rows: [],
      });
    groups.get(key)!.rows.push(row);
  }
  return (
    <>
      {group === "none" && (
        <div className="workspace-directory-columns">
          <span>对话</span>
          <span>个人文件夹</span>
          <span />
        </div>
      )}
      {[...groups].map(([key, section], groupIndex) => (
        <section key={key} className="workspace-directory-group">
          {group !== "none" && (
            <button
              className="workspace-directory-group-heading"
              aria-expanded={!!search || !collapsed.has(key)}
              aria-controls={`${prefix}-group-${groupIndex}`}
              onClick={() => toggle(key)}
            >
              <UiIcon name="chevronDown" />
              <span>{section.label}</span>
              <small>{section.rows.length}</small>
            </button>
          )}
          <ul
            id={`${prefix}-group-${groupIndex}`}
            className="workspace-directory-rows"
            hidden={!search && group !== "none" && collapsed.has(key)}
          >
            {section.rows.map((row, index) => {
              const id = rowKey(row),
                open = expanded === id;
              const detailId = `${prefix}-${groupIndex}-${index}`;
              const folderId =
                navigation?.assignments[row.resourceId ?? ""] ?? "";
              const folder =
                navigation?.folders.find((f) => f.id === folderId)?.name ??
                "未分类";
              const sameName =
                allRows.filter(
                  (r) =>
                    r.ref.sessionId === row.ref.sessionId &&
                    r.name === row.name,
                ).length > 1;
              const actions = [
                ...(navigation && row.resourceId
                  ? [
                      {
                        label: "移动到文件夹",
                        onClick: () =>
                          setEditor({ kind: "move", row, folderId }),
                      },
                    ]
                  : []),
                ...(admin
                  ? [
                      {
                        label: "重命名",
                        onClick: () =>
                          setEditor({
                            kind: "metadata",
                            row,
                            name: row.name,
                            archived: row.archived,
                            action: "rename",
                          }),
                      },
                      {
                        label: row.archived ? "取消归档" : "归档对话",
                        onClick: () =>
                          setEditor({
                            kind: "metadata",
                            row,
                            name: row.name,
                            archived: !row.archived,
                            action: "archive",
                          }),
                      },
                    ]
                  : []),
              ];
              return (
                <li
                  key={id}
                  className={`workspace-directory-row${open ? " is-expanded" : ""}`}
                >
                  <div className="workspace-directory-row-main">
                    <a
                      className="workspace-directory-row-link"
                      title={`打开 ${row.name}`}
                      href={viewHref({
                        plugin: "conversations",
                        view: "history",
                        resource: conversationResource(row.ref),
                      })}
                    >
                      <UiIcon
                        name="chat"
                        className="workspace-directory-chat"
                      />
                      <span className="workspace-directory-row-name">
                        <span>
                          {row.name}
                          {sameName && (
                            <small className="workspace-directory-same-id">
                              {" "}
                              #{row.ref.conversationId}
                            </small>
                          )}
                          {row.archived && (
                            <small className="workspace-directory-archived">
                              已归档
                            </small>
                          )}
                        </span>
                        <small
                          title={`所属 Session：${sessionName(row.ref.sessionId, sessions)}${sameName ? ` · Conversation ID ${row.ref.conversationId}` : ""}`}
                        >
                          <span className="workspace-directory-row-source">
                            所属 Session：
                            {sessionName(row.ref.sessionId, sessions)}
                          </span>
                          <span
                            className="workspace-directory-mobile-folder"
                            title={folder}
                          >
                            {" "}
                            · {folder}
                          </span>
                        </small>
                      </span>
                    </a>
                    <span
                      className="workspace-directory-row-folder"
                      title={folder}
                    >
                      {folderId && <UiIcon name="folder" />}
                      <span>{folder}</span>
                    </span>
                    <div className="workspace-directory-row-actions">
                      <IconButton
                        label={`${open ? "收起" : "展开"} ${row.name} 的详情`}
                        icon={<UiIcon name="chevronDown" />}
                        variant="ghost"
                        className="workspace-directory-icon workspace-directory-expand"
                        aria-expanded={open}
                        aria-controls={detailId}
                        onClick={() => setExpanded(open ? null : id)}
                      />
                      {actions.length > 0 ? (
                        <MoreMenu
                          label={`更多操作：${row.name}`}
                          icon={<UiIcon name="more" />}
                          className="workspace-directory-icon"
                          alignment="end"
                          presentation="adaptive"
                          isDisabled={blocked}
                          items={actions}
                        />
                      ) : (
                        <span className="workspace-directory-icon-space" />
                      )}
                    </div>
                  </div>
                  {open && (
                    <div
                      id={detailId}
                      className="workspace-directory-row-detail"
                    >
                      <dl>
                        <div>
                          <dt>Session ID</dt>
                          <dd>
                            <code>{row.ref.sessionId}</code>
                            <IconButton
                              label="复制 Session ID"
                              icon={<UiIcon name="copy" />}
                              variant="ghost"
                              className="workspace-directory-icon"
                              onClick={() => copy(row.ref.sessionId)}
                            />
                          </dd>
                        </div>
                        <div>
                          <dt>Conversation ID</dt>
                          <dd>
                            <code>{row.ref.conversationId}</code>
                            <IconButton
                              label="复制 Conversation ID"
                              icon={<UiIcon name="copy" />}
                              variant="ghost"
                              className="workspace-directory-icon"
                              onClick={() => copy(row.ref.conversationId)}
                            />
                          </dd>
                        </div>
                      </dl>
                      {!!actions.length && (
                        <div className="workspace-directory-detail-actions">
                          {actions.map((action) => (
                            <Button
                              key={action.label}
                              label={action.label}
                              variant="ghost"
                              isDisabled={blocked}
                              onClick={action.onClick}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
