import { BuiltinWorkspace } from "../../app/useWorkspaceBinding.js";
import { workspaceOwner } from "../../integrations/pakka/workspace.js";
import { ComposerIcon } from "./ComposerIcons.js";
import { ConversationUsage, UsageIcon } from "./ConversationUsage.js";
import { NotebookTool } from "./notebook/NotebookTool.js";
import type { EntryRef, SourceAction } from "./notebook/source-actions.js";
import { Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ConversationInputHistory } from "@pakka/protocol/webui";
import type { AgentRef } from "@pakka/protocol/pocket";
import { readDenied } from "./answer-read.js";
import type { UiViewProps } from "@pakka/webui-sdk";
import { conversationReference } from "../../integrations/pakka/resources.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { ConversationPanelHost } from "./ConversationPanel.js";
import { RetrySettings } from "./retry/RetrySettings.js";
import { RetryShortcut, ReviewOriginal, supported as supportsRetries } from "./retry/service.js";
import { HistoryBody } from "./HistoryBody.js";
import { ReadingIcon } from "./ReadingIcons.js";
import { ReplyHost } from "./figures/reply.js";
import { AnswerStream, useAnswerStream } from "./figures/stream.js";
import { ReadingState } from "./ReadingState.js";
import { useConversationHistory } from "./useConversationHistory.js";
import { useConversationName } from "./useConversationName.js";
import { Composer } from "./Composer.js";
import { InputActivity } from "./InputActivity.js";
import { ForkConversation } from "./ForkConversation.js";
import { usePeopleSettings } from "../identity/usePeopleSettings.js";
import { Collaboration } from "./Collaboration.js";
import { useToolbarPopover } from "./useToolbarPopover.js";
import { ReadingWidth, useReadingWidth } from "./ReadingWidth.js";
import { MoreIcon } from "./ReadingIcons.js";
import { useFleet } from "../fleet/FleetContext.js";
import { useFleetUi } from "../fleet/FleetUiContext.js";
import { ShellConversationSlots } from "../../app/ShellTopBar.js";
import "./conversation.css";
import "./floating-composer.css";

const resolutionLabels = {
  loaded: "",
  unloaded: "正在查看已保存的对话记录",
  unavailable: "原来源不可得",
  forbidden: "无权读取原资源",
  "identity-mismatch": "原 Session 身份不符",
};
const observationLabels = {
  reading: "正在连接实时更新…",
  baseline: "已取回记录，等待实时更新 · 暂不能发送",
  live: "",
  recovering: "正在重新连接，新的消息可能延迟显示",
  stopped: "实时更新已暂停",
  saved: "正在查看已保存的对话记录",
};
export function ConversationView({
  ui,
  bindings: wire,
  contributions,
  onTitle,
}: UiViewProps<PakkaConnection> & {
  contributions?: (target: AgentRef, menuTarget: HTMLElement) => ReactNode;
  onTitle?(name: string): void;
}) {
  const [chatTarget, setChatTarget] = useState<HTMLDivElement | null>(null);
  const [menuTarget, setMenuTarget] = useState<HTMLDivElement | null>(null);
  const [retryOpen, setRetryOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const menuTrigger = useRef<HTMLElement>(null);
  const menu = useToolbarPopover();
  function closeUsage() {
    setUsageOpen(false);
    requestAnimationFrame(() => {
      const trigger = usageTrigger.current?.getClientRects().length
        ? usageTrigger.current
        : menuTrigger.current;
      trigger?.focus({ preventScroll: true });
    });
  }
  const [settingsTarget, setSettingsTarget] = useState<HTMLDivElement | null>(null);
  const [feedbackTarget, setFeedbackTarget] = useState<HTMLDivElement | null>(null);
  const [stopTarget, setStopTarget] = useState<HTMLDivElement | null>(null);
  const [searchTarget, setSearchTarget] = useState<HTMLDivElement | null>(null);
  const reconnect = useContext(BuiltinWorkspace)?.reconnect;
  const personal = usePeopleSettings(wire).mode === "personal";
  const sourceAction = useRef<SourceAction>(null);
  const [located, setLocated] = useState<EntryRef | null>(null),
    [locationError, setLocationError] = useState("");
  const locationRead = useRef<AbortController | null>(null);
  useEffect(() => () => locationRead.current?.abort(), [ui, wire]);
  const readingWidth = useReadingWidth();
  const reference = useMemo(() => conversationReference(ui.resource), [ui]);
  const [before, setBefore] = useState<string | undefined>();
  const retryNow = useRef<((target: AgentRef) => void) | null>(null);
  const openWork = useRef<(id: string) => void>(null);
  const [inputs, setInputs] = useState<ConversationInputHistory | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [followRevision, setFollowRevision] = useState(0);
  const [forkEntry, setForkEntry] = useState<string | null>(null);
  const scroll = useRef<HTMLElement>(null);
  const [readingControls, setReadingControls] = useState<HTMLElement | null>(null);
  const {
    resolution,
    history,
    error,
    loading,
    observation,
    withdraw,
    paintTail,
    recovery,
    bindings,
    paused,
    pausedAt,
    restricted,
  } = useConversationHistory(ui, wire, reference, before, refresh);
  const online = !paused && !loading && !error && observation === "live";
  useEffect(() => {
    if (restricted) setInputs(null);
    if (paused) {
      setForkEntry(null);
      setUsageOpen(false);
      setRetryOpen(false);
      locationRead.current?.abort();
    }
  }, [paused, restricted]);
  const answerStream = useAnswerStream(
    { connection: bindings, conversation: reference, ui },
    history?.status === "loaded" && !before ? history.snapshot.live : undefined,
    withdraw,
  );
  const name = useConversationName(
    ui,
    bindings,
    reference,
    resolution?.status === "loaded",
    refresh,
  );
  const title =
    resolution?.status === "loaded" && name ? name : `Conversation ${reference.conversationId}`;
  useEffect(() => {
    if (!ui.signal.aborted && !bindings.signal.aborted) onTitle?.(title);
  }, [title, onTitle, ui.signal, bindings.signal]);
  const page = history?.status === "loaded" ? history.snapshot : history?.page;
  async function locate(source: EntryRef) {
    locationRead.current?.abort();
    const c = new AbortController();
    locationRead.current = c;
    const signal = AbortSignal.any([ui.signal, bindings.signal, c.signal]);
    setLocationError("");
    setLocated(null);
    try {
      await bindings.services.request(
        {
          op: "resource.content",
          reference,
          content: source.content,
          range: { offset: 0, length: 8 },
        },
        { signal },
      );
      if (!page?.entries.some((e) => e.id === source.content.entryId)) {
        let boundary: string | undefined;
        for (;;) {
          const { history: h } = await bindings.services.request(
            {
              op: "resource.history",
              reference,
              options: {
                limit: 32,
                maxBytes: 131072,
                ...(boundary ? { beforeEntryId: boundary } : {}),
              },
            },
            { signal },
          );
          const p = h.status === "loaded" ? h.snapshot : h.page;
          if (p.entries.some((e) => e.id === source.content.entryId)) {
            setBefore(boundary);
            break;
          }
          if (!p.entriesTruncated || !p.olderBeforeId || p.olderBeforeId === boundary)
            throw Error("原内容暂不可用");
          boundary = p.olderBeforeId;
        }
      }
      signal.throwIfAborted();
      setLocated(source);
    } catch (reason) {
      if (!signal.aborted && readDenied(reason)) withdraw();
      else if (!signal.aborted) setLocationError("原内容暂不可用");
    }
  }
  const running = history?.status === "loaded" && history.snapshot.live.busy;
  const status = history?.status ?? resolution?.status;
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const activeNode =
    (bindings.nodeId ? fleet.nodes.find((item) => item.nodeId === bindings.nodeId) : null) ?? null;
  const degradedMods =
    activeNode?.modpack?.negotiation.extensions.filter(
      (item: { verdict: string }) => item.verdict === "degraded-ui-unsupported",
    ) ?? [];
  const primaryDegradedMod = degradedMods[0];
  let stateText = "正在核对原资源…";
  if (status === "loaded") stateText = observationLabels[observation];
  else if (status) stateText = resolutionLabels[status];
  if (wire.detached) stateText = page ? "离线 · 刷新重连" : "尚未取得记录 · 刷新重连";
  else if ((paused || observation === "recovering") && page)
    stateText = observation === "stopped" ? "同步已暂停 · 刷新重连" : "正在重连 · 暂不能发送";
  return (
    <ConversationPanelHost style={readingWidth.style}>
      <ShellConversationSlots
        ui={ui}
        title={
          <>
            <h1 title={title}>{title}</h1>
            {stateText && (
              <span className="conversation-state" role="status">
                {stateText}
              </span>
            )}
          </>
        }
      >
        <div className="conversation-top-actions">
          <button
            ref={usageTrigger}
            className="reader-action usage-desktop-entry"
            type="button"
            title="用量与调用"
            aria-label="用量与调用"
            disabled={paused}
            onClick={() => setUsageOpen(true)}
          >
            <UsageIcon />
          </button>
          <ReadingWidth preference={readingWidth} />
          <div ref={setSearchTarget} className="conversation-search-controls">
            {!page && resolution?.status === "loaded" && (
              <button className="reader-action" aria-label="搜索对话" type="button" disabled>
                <ComposerIcon name="search" />
              </button>
            )}
          </div>
          <button
            className="reader-action"
            type="button"
            aria-label="刷新对话记录"
            title="刷新对话记录"
            onClick={() => (reconnect ? reconnect() : setRefresh((value) => value + 1))}
          >
            <ReadingIcon name="refresh" />
          </button>
          {resolution?.status === "loaded" && (
            <InputActivity
              openWork={openWork}
              key={JSON.stringify([workspaceOwner(bindings), resolution.target])}
              stopTarget={stopTarget}
              ui={ui}
              connection={bindings}
              target={resolution.target}
              page={inputs}
              entries={history?.status === "loaded" ? history.snapshot.entries : []}
              locate={(source) => void locate(source)}
              setPage={setInputs}
              revision={refresh}
              running={running}
              disabled={paused || history?.status !== "loaded"}
              live={online}
            />
          )}

          {online && resolution?.status === "loaded" && (
            <NotebookTool
              key={JSON.stringify(reference)}
              ref={sourceAction}
              ui={ui}
              connection={bindings}
              target={resolution.target}
              locate={(r) => void locate(r)}
            />
          )}
          <div ref={setSettingsTarget} className="conversation-settings-control" />
          <details className="conversation-reference" ref={menu}>
            <summary
              ref={menuTrigger}
              className="reader-action"
              aria-label="对话操作"
              title="对话操作"
            >
              <MoreIcon />
            </summary>
            <div className="reference-content">
              <button
                className="reader-action usage-mobile-entry"
                type="button"
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  setUsageOpen(true);
                }}
              >
                <UsageIcon />
                用量与调用
              </button>
              <button
                className="reader-action"
                type="button"
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  menuTrigger.current?.focus({ preventScroll: true });
                  setRefresh((value) => value + 1);
                }}
              >
                <ReadingIcon name="refresh" />
                刷新对话记录
              </button>
              {online && resolution?.status === "loaded" && supportsRetries(bindings) && (
                <button
                  className="reader-action"
                  type="button"
                  onClick={() => {
                    menu.current?.removeAttribute("open");
                    menuTrigger.current?.focus({ preventScroll: true });
                    setRetryOpen(true);
                  }}
                >
                  <ReadingIcon name="refresh" />
                  生成重试
                </button>
              )}
              {!personal && resolution?.status === "loaded" && <div ref={setChatTarget} />}
              <div ref={setMenuTarget} />
              <h2>会话标识</h2>
              <p className="identifier">Session {reference.sessionId}</p>
              <p className="identifier">Conversation {reference.conversationId}</p>
              <p className="muted">可用于在其他客户端找到同一段对话。</p>
            </div>
          </details>
        </div>
      </ShellConversationSlots>
      <Suspense fallback={null}>
        {online &&
          resolution?.status === "loaded" &&
          menuTarget &&
          contributions?.(resolution.target, menuTarget)}
      </Suspense>
      <section
        ref={scroll}
        className="conversation-reading"
        tabIndex={0}
        aria-label="Conversation 阅读区"
      >
        <div className="conversation-reading-column">
          {primaryDegradedMod && (
            <div className="conversation-modpack-banner" role="status">
              <span>
                <strong>模组部分降级：</strong>
                {primaryDegradedMod.id} 的前端界面与当前客户端不兼容，已隔离该界面。
              </span>
              <button
                type="button"
                className="fleet-btn"
                onClick={() => fleetUi.openOverlay("modpack")}
              >
                查看对齐详情
              </button>
            </div>
          )}
          {online && resolution?.status === "loaded" && !personal && (
            <Collaboration
              ui={ui}
              connection={bindings}
              target={resolution.target}
              menu={chatTarget}
              returnFocus={() => menuTrigger.current?.focus({ preventScroll: true })}
            />
          )}
          {locationError && <p role="alert">{locationError}</p>}
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          {resolution && resolution.status !== "loaded" && resolution.status !== "unloaded" && (
            <div className="surface flow">
              <h2>{resolutionLabels[resolution.status]}</h2>
              <p>请检查会话标识，以及当前账号是否仍有权读取这段对话。</p>
            </div>
          )}
          {!error &&
            resolution &&
            !history &&
            (resolution.status === "loaded" || resolution.status === "unloaded") && (
              <p role="status">正在读取原历史…</p>
            )}
          {history?.status === "unloaded" && (
            <p className="saved-banner">
              这里显示原 Session 最后保存的内容。保存状态为
              {history.page.saved.busy ? "处理中" : "空闲"}；浏览不会恢复执行。
            </p>
          )}
          {online && resolution?.status === "loaded" && bindings.person.role === "admin" && (
            <ForkConversation
              ui={ui}
              connection={bindings}
              target={resolution.target}
              entryId={forkEntry}
              close={() => setForkEntry(null)}
            />
          )}
          <ReplyHost.Provider
            value={{
              ui,
              connection: bindings,
              conversation: reference,
              inputs,
              target: resolution?.status === "loaded" ? resolution.target : undefined,
              ready: online && !before && !running && history?.status === "loaded",
            }}
          >
            <AnswerStream.Provider value={answerStream}>
              <ReadingState
                paused={paused || observation === "recovering"}
                synced={pausedAt}
                withdraw={withdraw}
                followRevision={followRevision}
                controls={readingControls}
                key={JSON.stringify([workspaceOwner(wire), reference, restricted])}
              >
                {page && (
                  <>
                    <RetryShortcut value={retryNow}>
                      <ReviewOriginal
                        value={(item) => {
                          if (
                            paused ||
                            !item.receiptId ||
                            resolution?.status !== "loaded" ||
                            !bindings.serviceFeatures.includes("primary-work.read")
                          )
                            return;
                          const receipt = inputs?.items.find(
                            ({ receipt: r }) =>
                              r.id === item.receiptId &&
                              r.entryId === item.inputEntryId &&
                              r.actorId === bindings.person.id &&
                              r.target.sessionId === reference.sessionId &&
                              r.target.conversationId === reference.conversationId,
                          )?.receipt;
                          if (receipt) return () => openWork.current?.(receipt.id);
                        }}
                      >
                        <HistoryBody
                          key={JSON.stringify([workspaceOwner(wire), reference, before])}
                          paintTail={paintTail}
                          recovery={recovery}
                          followRevision={before ? 0 : followRevision}
                          scroll={scroll}
                          controls={readingControls}
                          searchTarget={searchTarget}
                          onSource={
                            online && resolution?.status === "loaded"
                              ? (mode, r, text) => sourceAction.current?.(mode, r, text)
                              : undefined
                          }
                          located={located}
                          clearLocated={() => setLocated(null)}
                          canStart={
                            history?.status === "loaded" &&
                            online &&
                            !before &&
                            !page.entriesTruncated &&
                            !running &&
                            !error &&
                            !loading
                          }
                          entries={page.entries}
                          boundary={page.entriesTruncated ? page.olderBeforeId : undefined}
                          exitOlder={
                            before
                              ? () => {
                                  setBefore(undefined);
                                  setLocated(null);
                                  setFollowRevision((n) => n + 1);
                                }
                              : undefined
                          }
                          inputs={resolution?.status === "loaded" ? inputs : null}
                          retryTarget={
                            resolution?.status === "loaded" ? resolution.target : undefined
                          }
                          connected={!before && observation === "live" && !loading && !error}
                          processingLive={
                            !before && observation === "live" && !loading && !error && running
                          }
                          live={
                            history?.status === "loaded" && !before
                              ? history.snapshot.live
                              : undefined
                          }
                          onFork={
                            online &&
                            resolution?.status === "loaded" &&
                            bindings.person.role === "admin"
                              ? setForkEntry
                              : undefined
                          }
                          ui={ui}
                          connection={bindings}
                          conversation={reference}
                        />
                      </ReviewOriginal>
                    </RetryShortcut>
                  </>
                )}
              </ReadingState>
            </AnswerStream.Provider>
          </ReplyHost.Provider>
        </div>
      </section>
      <div className="conversation-reading-controls">
        <div className="composer-feedback" role="status" ref={setFeedbackTarget} />
        <nav
          ref={setReadingControls}
          className="conversation-follow-controls"
          aria-label="本页阅读导航"
        />
      </div>
      {resolution?.status === "loaded" && (
        <footer className="compose-pane">
          <div className="conversation-compose">
            <Composer
              retryNow={
                !before && !located && !retryOpen && !usageOpen && !forkEntry
                  ? (ref) => retryNow.current?.(ref)
                  : undefined
              }
              conversationTitle={title}
              feedbackTarget={feedbackTarget}
              settingsTarget={settingsTarget}
              stopTarget={setStopTarget}
              ui={ui}
              connection={bindings}
              target={resolution.target}
              disabled={!online}
              running={running}
              onSubmitted={() => setFollowRevision((value) => value + 1)}
              changed={() => {
                setBefore(undefined);
                setRefresh((value) => value + 1);
              }}
            />
          </div>
        </footer>
      )}
      {online && resolution?.status === "loaded" && (
        <RetrySettings
          open={retryOpen}
          setOpen={setRetryOpen}
          ui={ui}
          connection={bindings}
          target={resolution.target}
          disabled={loading || !!error}
        />
      )}
      {!paused && usageOpen && (
        <ConversationUsage
          ui={ui}
          connection={bindings}
          reference={reference}
          title={title}
          close={closeUsage}
          locate={(source) => {
            closeUsage();
            void locate(source);
          }}
        />
      )}
    </ConversationPanelHost>
  );
}
