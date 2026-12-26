import { workspaceEntryState } from "./workspace-entry.js";
import { useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Selector } from "@astryxdesign/core/Selector";
import { IconButton } from "@astryxdesign/core/IconButton";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { UiIcon } from "../../sdk/icons.js";
import { WorkspaceDialog } from "./WorkspaceDialog.js";
import {
  WorkspaceDirectoryList,
  sessionName,
} from "./WorkspaceDirectoryList.js";
import "./workspace-directory.css";
import { WorkspaceEditor, type Editor } from "./WorkspaceEditor.js";
import { PersonalOrganization } from "./PersonalOrganization.js";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { PocketClientResult } from "@pakka/client/pocket";
import type {
  PocketPersonalNavigation,
  PocketNavigationAction,
} from "@pakka/protocol/pocket";
import { conversationResource } from "../../integrations/pakka/resources.js";
import { workspaceFeedback } from "./workspace-feedback.js";
import {
  useWorkspaceChange,
  type WorkspaceOriginal,
} from "../../integrations/pakka/useWorkspaceChange.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

type Listing = Extract<PocketClientResult, { kind: "list" }>;
type Sessions = Extract<PocketClientResult, { kind: "sessions" }>;

export function WorkspaceView({ ui, bindings }: UiViewProps<PakkaConnection>) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [sessions, setSessions] = useState<Sessions | null>(null);
  const [navigation, setNavigation] = useState<PocketPersonalNavigation | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState("*");
  const [folder, setFolder] = useState("*");
  const [archived, setArchived] = useState("active");
  const [search, setSearch] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [resolving, setResolving] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [panel, setPanel] = useState<"sources" | "folders" | "locate" | null>(
    null,
  );
  const [group, setGroup] = useState("none");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [reopening, setReopening] = useState<string | null>(null);
  const [awaitingReopenRead, setAwaitingReopenRead] = useState(false);
  const reopenCheck = useRef<{ id: string } | null>(null);

  const change = useWorkspaceChange(ui, bindings, "workspace");
  const blocked = change.busy || !!change.pending;
  const alive = () => !ui.signal.aborted && !bindings.signal.aborted;
  useEffect(() => {
    const controller = new AbortController();
    const checkingReopen = reopenCheck.current;
    const signal = AbortSignal.any([
      controller.signal,
      requestSignal(ui.signal, bindings),
    ]);
    setLoading(true);
    setError(null);
    void Promise.all([
      bindings.workbench.request({ op: "list" }, { signal }),
      bindings.workbench.request({ op: "session.list" }, { signal }),
      bindings.workbench.request({ op: "navigation.read" }, { signal }),
    ])
      .then(([list, sessionList, personal]) => {
        if (signal.aborted) return;
        if (
          list.kind !== "list" ||
          sessionList.kind !== "sessions" ||
          personal.kind !== "navigation"
        )
          throw new Error("工作台数据未得到确认。");
        setListing(list);
        setSessions(sessionList);
        setNavigation(personal.view);
        if (checkingReopen && reopenCheck.current === checkingReopen) {
          reopenCheck.current = null;
          setAwaitingReopenRead(false);
          ui.notice({
            tone: "info",
            key: `reopen:${checkingReopen.id}`,
            message:
              sessionList.sessions.find((row) => row.id === checkingReopen.id)
                ?.status === "ready"
                ? "Session 已重新打开"
                : "已刷新 Session 状态",
          });
        }
      })
      .catch((reason) => {
        if (!signal.aborted) {
          setListing(null);
          setSessions(null);
          setNavigation(null);
          setError(describeFailure(reason, "read"));
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [bindings, ui, refresh]);
  useEffect(() => {
    const update = (e: Event) => {
      if ((e as CustomEvent).detail === bindings.person.id)
        setRefresh((v) => v + 1);
    };
    window.addEventListener("pakka-workspace-changed", update);
    return () => window.removeEventListener("pakka-workspace-changed", update);
  }, [bindings]);
  useEffect(() => setOffset(0), [selected, folder, archived, search]);
  async function complete(
    confirmation:
      | { result: PocketClientResult; original: WorkspaceOriginal }
      | undefined,
  ) {
    if (!confirmation || !alive()) return;
    const { result, original } = confirmation;
    setEditor(null);
    setRefresh((value) => value + 1);
    ui.notice({
      tone: "success",
      key: original.requestId,
      message: workspaceFeedback(original).confirmed,
    });
    if (result.kind === "managed.session" && result.session)
      setSelected(result.session.id);
    const ref =
      result.kind === "reference"
        ? result.ref
        : result.kind === "conversation.operation" &&
            result.command !== "conversation.set"
          ? result.result
          : null;
    if (ref)
      await ui.navigate(conversationResource(ref)).catch((reason) => {
        if (alive()) setError(describeFailure(reason));
      });
  }
  async function personal(action: PocketNavigationAction) {
    if (!navigation) return;
    await complete(
      await change.run(
        {
          op: "navigation.update",
          input: {
            requestId: crypto.randomUUID(),
            expectedVersion: navigation.version,
            action,
          },
        },
        {
          folderName:
            "folderId" in action
              ? navigation.folders.find((row) => row.id === action.folderId)
                  ?.name
              : undefined,
          conversationName:
            action.kind === "assign"
              ? listing?.navigation?.find(
                  (row) => row.resourceId === action.resourceId,
                )?.name
              : undefined,
        },
      ),
    );
  }
  async function save() {
    if (!editor || blocked) return;
    const requestId = crypto.randomUUID();
    if (editor.kind === "session")
      await complete(
        await change.run({
          op: "session.create",
          requestId,
          name: editor.name.trim(),
          cwd: editor.cwd.trim(),
        }),
      );
    else if (editor.kind === "conversation")
      await complete(
        await change.run({
          op: "create",
          requestId,
          name: editor.name.trim(),
          profile: editor.profile,
          sessionId: editor.sessionId,
          ...(editor.cwd.trim()
            ? { configuration: { cwd: editor.cwd.trim() } }
            : {}),
        }),
      );
    else if (editor.kind === "metadata")
      await complete(
        await change.run({
          op: "conversation.set",
          target: editor.row.ref,
          input: {
            requestId,
            expectedVersion: editor.row.version,
            name: editor.name.trim(),
            archived: editor.archived,
          },
        }),
      );
    else if (editor.kind === "move") {
      if (editor.row.resourceId)
        await personal({
          kind: "assign",
          resourceId: editor.row.resourceId,
          folderId: editor.folderId || null,
        });
    } else if (editor.kind === "folder-delete")
      await personal({ kind: "folder.delete", folderId: editor.id });
    else
      await personal(
        editor.id
          ? {
              kind: "folder.rename",
              folderId: editor.id,
              name: editor.name.trim(),
            }
          : { kind: "folder.create", name: editor.name.trim() },
      );
  }
  async function reopen(id: string) {
    if (reopening || awaitingReopenRead || loading) return;
    setReopening(id);
    setError(null);
    try {
      const result = await bindings.workbench.request(
        { op: "session.reopen", sessionId: id },
        { signal: requestSignal(ui.signal, bindings) },
      );
      if (result.kind !== "session.state")
        throw new Error("Session 重开结果未确认。");
      if (alive()) {
        ui.notice({
          tone: "info",
          key: `reopen:${id}`,
          message:
            result.session.status === "ready"
              ? "Session 已重新打开"
              : "Session 尚未就绪，请刷新工作台查看状态",
        });
        setSessions((current) =>
          current
            ? {
                ...current,
                sessions: current.sessions.map((row) =>
                  row.id === id ? result.session : row,
                ),
              }
            : current,
        );
        setRefresh((value) => value + 1);
      }
    } catch (reason) {
      if (alive()) {
        reopenCheck.current = { id };
        setAwaitingReopenRead(true);

        setError(describeFailure(reason));
      }
    } finally {
      if (alive()) setReopening(null);
    }
  }
  const rows = (listing?.navigation ?? [])
    .filter(
      (row) =>
        (selected === "*" || row.ref.sessionId === selected) &&
        (archived === "all" || (archived === "archived") === row.archived) &&
        (folder === "*" ||
          (navigation?.assignments[row.resourceId ?? ""] ?? "") === folder) &&
        [
          row.name,
          row.ref.sessionId,
          row.ref.conversationId,
          sessionName(row.ref.sessionId, sessions),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
    )
    .sort((a, b) =>
      navigation?.mode === "session"
        ? sessionName(a.ref.sessionId, sessions).localeCompare(
            sessionName(b.ref.sessionId, sessions),
          ) ||
          a.ref.sessionId.localeCompare(b.ref.sessionId) ||
          a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name),
    );
  const pageOffset = Math.min(
    offset,
    Math.max(0, Math.ceil(rows.length / 50) - 1) * 50,
  );
  const defaults = sessions?.defaults;
  const selectedSession = sessions?.sessions.find((row) => row.id === selected);
  const unavailable =
    sessions?.sessions.filter((row) => row.status !== "ready") ?? [];
  const readySessions =
    sessions?.sessions.filter((row) => row.status === "ready") ?? [];
  const canCreate = !!sessions?.canCreate && !!defaults;
  const hasFilters = !!search || folder !== "*" || archived !== "active";
  const emptyState = workspaceEntryState({
    filtered: hasFilters,
    canCreate,
    readyCount: readySessions.length,
    unavailableCount: unavailable.length,
    selectedName: selectedSession?.name,
  });
  function createSession() {
    if (!canCreate || !defaults || blocked) return;
    setEditor({ kind: "session", name: "", cwd: defaults.cwd });
  }
  function createConversation() {
    if (!canCreate || !defaults || blocked || !readySessions.length) return;
    setEditor({
      kind: "conversation",
      name: "",
      sessionId:
        selectedSession?.status === "ready"
          ? selectedSession.id
          : (sessions?.sessions.find((row) => row.status === "ready")?.id ??
            ""),
      profile: defaults.profile,
      cwd: "",
    });
  }
  function clearFilters() {
    setSearch("");
    setSelected("*");
    setFolder("*");
    setArchived("active");
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (alive()) ui.notice({ tone: "success", message: "已复制" });
    } catch {
      if (alive())
        ui.notice({ tone: "error", message: "复制失败，请选择原文复制。" });
    }
  }
  return (
    <section className="workspace-directory">
      <header className="workspace-directory-heading">
        <h1>Session 与对话</h1>
        <div className="workspace-directory-heading-actions">
          <IconButton
            label={loading ? "正在读取…" : "刷新对话目录"}
            icon={<UiIcon name="refresh" />}
            variant="ghost"
            className="workspace-directory-icon workspace-directory-refresh"
            isDisabled={loading}
            onClick={() => setRefresh((v) => v + 1)}
          />
          {canCreate && (
            <>
              <Button
                label="新建 Session"
                variant={readySessions.length ? "secondary" : "primary"}
                isDisabled={blocked}
                onClick={createSession}
              />
              <Button
                label="新建对话"
                variant={readySessions.length ? "primary" : "secondary"}
                isDisabled={blocked || !readySessions.length}
                onClick={createConversation}
              />
            </>
          )}
          <MoreMenu
            label="目录操作"
            icon={<UiIcon name="more" />}
            alignment="end"
            presentation="adaptive"
            items={[
              { label: "Session 来源", onClick: () => setPanel("sources") },
              ...(navigation
                ? [
                    {
                      label: "文件夹与排序",
                      onClick: () => setPanel("folders"),
                    },
                  ]
                : []),
              { label: "按 ID 打开原历史", onClick: () => setPanel("locate") },
              {
                label: "刷新目录",
                isDisabled: loading,
                onClick: () => setRefresh((v) => v + 1),
              },
            ]}
          />
        </div>
      </header>
      <div className="workspace-directory-subtitle">
        已加载的对话 ·{" "}
        <button
          className="workspace-directory-text"
          onClick={() => setPanel("sources")}
        >
          {sessions
            ? sessions.sessions.filter((s) => s.status === "ready").length +
              " 个 Session"
            : "查看 Session 来源"}
        </button>
      </div>
      {(error ?? change.error) && (
        <p role="alert" className="error-text">
          {error ?? change.error}
        </p>
      )}
      {(awaitingReopenRead || unavailable.length > 0) && (
        <div className="workspace-directory-notice">
          <div>
            {awaitingReopenRead
              ? "还不能确认 Session 是否已重新打开。请刷新目录查看状态。"
              : unavailable.length + " 个 Session 尚未加载"}
            <p className="muted">
              已加载的对话仍可访问；已知引用可用于读取原历史。
            </p>
          </div>
          <Button
            label="查看来源"
            variant="ghost"
            onClick={() => setPanel("sources")}
          />
        </div>
      )}
      {(!change.busy || change.checking) && change.pending && (
        <div className="workspace-directory-notice" role="status">
          <div>
            <p>
              {change.pending === "unreadable"
                ? "本地保存记录不可读。请保留记录，不要重复保存。"
                : "还不能确认是否" +
                  workspaceFeedback(change.pending).confirmed +
                  "。"}
            </p>
            {change.pending !== "unreadable" && (
              <details>
                <summary>保存详情</summary>
                <p className="identifier">请求号 {change.pending.requestId}</p>
              </details>
            )}
          </div>
          <Button
            label={
              change.pending === "unreadable"
                ? "无法查看保存状态"
                : workspaceFeedback(change.pending).lookup
            }
            isDisabled={change.busy || change.pending === "unreadable"}
            onClick={() => {
              void change.run().then(complete);
            }}
          />
        </div>
      )}
      <div className="workspace-directory-toolbar">
        <label className="workspace-directory-search">
          <UiIcon name="search" />
          <input
            aria-label="搜索名称或 ID"
            placeholder="搜索名称或 ID"
            value={search}
            autoComplete="off"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="workspace-directory-filters">
          <Selector
            label="所属 Session 筛选"
            isLabelHidden
            variant="ghost"
            value={selected}
            options={[
              { value: "*", label: "全部 Session" },
              ...(sessions?.sessions ?? []).map((row) => ({
                value: row.id,
                label: sessionName(row.id, sessions),
              })),
            ]}
            onChange={setSelected}
            presentation="adaptive"
            controlClassName="touch-control"
          />
          <Selector
            label="归档筛选"
            isLabelHidden
            variant="ghost"
            value={archived}
            options={[
              { value: "active", label: "未归档" },
              { value: "archived", label: "已归档" },
              { value: "all", label: "全部状态" },
            ]}
            onChange={setArchived}
            presentation="adaptive"
            controlClassName="touch-control"
          />
        </div>
      </div>
      <div className="workspace-directory-meta">
        <span>
          {listing
            ? rows.length + " 个对话"
            : loading
              ? "正在读取…"
              : "目录尚未载入"}
        </span>
        <div className="workspace-directory-group-controls">
          {(group === "folder" || folder !== "*") && (
            <Selector
              label="文件夹筛选"
              isLabelHidden
              variant="ghost"
              value={folder}
              options={[
                { value: "*", label: "全部文件夹" },
                { value: "", label: "未分类" },
                ...(navigation?.folders ?? []).map((row) => ({
                  value: row.id,
                  label: row.name,
                })),
              ]}
              onChange={setFolder}
              presentation="adaptive"
              controlClassName="touch-control"
            />
          )}
          <span>分组</span>
          <Selector
            label="目录分组"
            isLabelHidden
            variant="ghost"
            value={group}
            options={[
              { value: "none", label: "平铺" },
              { value: "folder", label: "个人文件夹" },
              { value: "session", label: "所属 Session" },
            ]}
            onChange={setGroup}
            presentation="adaptive"
            controlClassName="touch-control"
          />
        </div>
      </div>
      {listing &&
        (rows.length ? (
          <WorkspaceDirectoryList
            rows={rows.slice(pageOffset, pageOffset + 50)}
            allRows={listing.navigation ?? []}
            sessions={sessions}
            navigation={navigation}
            group={group}
            collapsed={collapsed}
            toggle={(key) =>
              setCollapsed((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })
            }
            search={search}
            expanded={expanded}
            setExpanded={setExpanded}
            setEditor={setEditor}
            blocked={blocked}
            admin={bindings.person.role === "admin"}
            copy={(text) => void copy(text)}
          />
        ) : (
          <div className="workspace-directory-empty">
            <UiIcon name="chat" />
            <h2>{emptyState.title}</h2>
            <p>{emptyState.description}</p>
            {emptyState.action === "clear" ? (
              <Button label="清除筛选" variant="ghost" onClick={clearFilters} />
            ) : (
              <div className="actions">
                {emptyState.action && (
                  <Button
                    label={
                      emptyState.action === "conversation"
                        ? "新建对话"
                        : "创建 Session"
                    }
                    onClick={
                      emptyState.action === "conversation"
                        ? createConversation
                        : createSession
                    }
                    isDisabled={blocked}
                  />
                )}
                {emptyState.showSources && (
                  <Button
                    label="查看 Session 来源"
                    variant="ghost"
                    onClick={() => setPanel("sources")}
                  />
                )}
              </div>
            )}
          </div>
        ))}
      {(rows.length > 50 || pageOffset > 0) && (
        <div className="workspace-directory-pagination">
          <Button
            label="上一页"
            variant="ghost"
            isDisabled={pageOffset === 0}
            onClick={() => setOffset(Math.max(0, pageOffset - 50))}
          />
          <span>
            {pageOffset + 1}–{Math.min(pageOffset + 50, rows.length)} /{" "}
            {rows.length}
          </span>
          <Button
            label="下一页"
            variant="ghost"
            isDisabled={pageOffset + 50 >= rows.length}
            onClick={() => setOffset(pageOffset + 50)}
          />
        </div>
      )}
      <footer className="workspace-directory-footer">
        <span>
          {navigation?.mode === "session"
            ? "按 Session 与名称排序"
            : "按名称排序"}{" "}
          · 仅展示已加载来源
        </span>
        <Button
          label="按 ID 打开原历史"
          variant="ghost"
          onClick={() => setPanel("locate")}
        />
      </footer>
      {panel && !editor && (
        <WorkspaceDialog
          title={
            {
              sources: "Session 来源",
              folders: "文件夹与排序",
              locate: "打开已知原历史",
            }[panel]
          }
          close={() => setPanel(null)}
        >
          {panel === "sources" && (
            <div className="flow">
              <p className="muted">
                一个 Session 可以包含多个对话。重新打开将沿用原 Session
                身份与历史。
              </p>
              {awaitingReopenRead && (
                <p role="status">重开结果待核对，请先刷新状态。</p>
              )}
              <Button
                label={loading ? "正在读取…" : "刷新 Session 状态"}
                variant="ghost"
                isDisabled={loading}
                onClick={() => setRefresh((v) => v + 1)}
              />
              <ul className="workspace-directory-sources">
                {sessions?.sessions.map((row) => (
                  <li key={row.id}>
                    <div className="workspace-directory-source-heading">
                      <strong>{sessionName(row.id, sessions)}</strong>
                      <span>
                        {row.status === "ready"
                          ? "已加载"
                          : row.status === "unknown"
                            ? "待核对"
                            : "未加载"}
                      </span>
                    </div>
                    <p className="identifier">{row.id}</p>
                    {row.cwd && <p className="identifier">{row.cwd}</p>}
                    {row.problem && <p>来源状态：{row.problem.kind}</p>}
                    {row.problem?.canReopen && sessions.canCreate && (
                      <Button
                        label="重新打开原 Session"
                        isDisabled={
                          !!reopening || awaitingReopenRead || loading
                        }
                        onClick={() => void reopen(row.id)}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {panel === "folders" && navigation && (
            <PersonalOrganization
              navigation={navigation}
              blocked={blocked}
              personal={personal}
              setEditor={setEditor}
            />
          )}
          {panel === "locate" && (
            <form
              className="flow"
              onSubmit={(event) => {
                event.preventDefault();
                if (resolving || !sessionId.trim() || !conversationId.trim())
                  return;
                setResolving(true);
                setError(null);
                void ui
                  .navigate(
                    conversationResource({
                      sessionId: sessionId.trim(),
                      conversationId: conversationId.trim(),
                    }),
                  )
                  .then((result) => {
                    if (alive()) {
                      if (
                        result.status !== "ready" &&
                        result.status !== "unloaded"
                      )
                        setError(
                          result.message ?? "原资源不可读：" + result.status,
                        );
                      else setPanel(null);
                    }
                  })
                  .catch((reason) => {
                    if (alive()) setError(describeFailure(reason, "read"));
                  })
                  .finally(() => {
                    if (alive()) setResolving(false);
                  });
              }}
            >
              {error && (
                <p role="alert" className="error-text">
                  {error}
                </p>
              )}
              <TextInput
                label="Session ID"
                value={sessionId}
                onChange={setSessionId}
                controlClassName="touch-control"
                autoComplete="off"
              />
              <TextInput
                label="Conversation ID"
                value={conversationId}
                onChange={setConversationId}
                controlClassName="touch-control"
                autoComplete="off"
              />
              <Button
                label={resolving ? "正在核对…" : "读取原历史"}
                type="submit"
                isDisabled={
                  resolving || !sessionId.trim() || !conversationId.trim()
                }
              />
            </form>
          )}
        </WorkspaceDialog>
      )}
      <WorkspaceEditor
        ui={ui}
        bindings={bindings}
        editor={editor}
        setEditor={setEditor}
        sessions={sessions}
        navigation={navigation}
        change={change}
        error={error}
        save={save}
      />
    </section>
  );
}
