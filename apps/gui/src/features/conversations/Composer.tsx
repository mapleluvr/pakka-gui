import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { type DraftBuffer, draftBuffer } from "../fleet/drafts.js";
import { Attachments } from "../materials/Attachments.js";
import { useMaterialDraft } from "../materials/useMaterialDraft.js";
import { useFleet } from "../fleet/FleetContext.js";
import { UiIcon } from "../../sdk/icons.js";
import { ComposerIcon } from "./ComposerIcons.js";
import { Dictation } from "./Dictation.js";
import { ThinkingPicker } from "./ThinkingPicker.js";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Dialog } from "@astryxdesign/core/Dialog";
import type { UiContext } from "@pakka/webui-sdk";
import type { AgentRef } from "@pakka/client/pocket";
import type { ModelCatalogItem } from "@pakka/protocol/webui";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { exactModel, modelKey, modelSelectionProblem } from "./modelCatalog.js";
import { ConversationModelPicker } from "./ConversationModelPicker.js";
import { pairedDraftNode, workspaceOwner } from "../../integrations/pakka/workspace.js";
import { dispatchExtensionCommand } from "../../integrations/pakka/extensions.js";
import { useConversationConfiguration } from "./useConversationConfiguration.js";
import { useExtensionCommand } from "./useExtensionCommand.js";
import { ConversationSettings } from "./ConversationSettings.js";
import { useConversationInput, type InputMode } from "./useConversationInput.js";

import { inputModeLabel, inputModeDescription, sendLabel } from "./input-labels.js";

function overlayOpen() {
  // Astryx retains the closed listboxes and menus for measurement.
  const selectors =
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]';
  return Array.from(document.querySelectorAll(selectors)).some(
    (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden",
  );
}
type ComposerProps = Omit<Parameters<typeof ScopedComposer>[0], "config" | "buffer">;
export function Composer(props: ComposerProps) {
  const { connection, target } = props;
  return (
    <ConfiguredComposer
      key={JSON.stringify([workspaceOwner(connection), target.sessionId, target.conversationId])}
      {...props}
    />
  );
}
// The write belongs to this conversation even when history publishes its
// new incarnation first. Input, draft actions and open pickers remain scoped.
function ConfiguredComposer(props: ComposerProps) {
  const { ui, connection, target, changed } = props;
  const { workspaces } = useFleet();
  const key = useMemo(
    () => ({
      nodeId: connection.nodeId
        ? pairedDraftNode(connection.nodeId, connection.fingerprint)
        : workspaceOwner(connection),
      personId: connection.person.id,
      sessionId: target.sessionId,
      conversationId: target.conversationId,
    }),
    [
      connection.nodeId,
      connection.hostId,
      connection.fingerprint,
      connection.sessionId,
      connection.origin,
      connection.person.id,
      target.sessionId,
      target.conversationId,
    ],
  );
  const buffer = useMemo(() => draftBuffer(workspaces, key), [workspaces, key]);
  const config = useConversationConfiguration(ui, connection, target, changed, buffer);
  return (
    <ScopedComposer
      key={JSON.stringify([target.key, target.profile, target.incarnation])}
      {...props}
      config={config}
      buffer={buffer}
    />
  );
}
function ScopedComposer({
  retryNow,
  config,
  buffer,
  conversationTitle,
  ui,
  connection,
  target,
  changed,
  onSubmitted,
  disabled,
  running,
  feedbackTarget,
  settingsTarget,
  stopTarget,
}: {
  retryNow?(ref: AgentRef): void;
  config: ReturnType<typeof useConversationConfiguration>;
  buffer: DraftBuffer;
  conversationTitle?: string;
  feedbackTarget: HTMLElement | null;
  settingsTarget: HTMLElement | null;
  stopTarget(element: HTMLDivElement | null): void;
  ui: UiContext;
  connection: PakkaConnection;
  target: AgentRef;
  changed(): void;
  onSubmitted?(): void;
  disabled: boolean;
  running: boolean;
}) {
  const extensionCommand = useExtensionCommand(ui, connection, target, changed);
  const subscribe = useCallback(
    (notify: () => void) => buffer.subscribe((shared) => (shared ? flushSync(notify) : notify())),
    [buffer],
  );
  const edit = useSyncExternalStore(subscribe, buffer.version);
  const draft = buffer.text();
  const delivery = useConversationInput(ui, connection, target, changed, buffer);
  const materials = useMaterialDraft(
    connection,
    ui,
    target,
    buffer,
    conversationTitle ?? target.conversationId,
  );
  const needsAdoption = buffer.needsAdoption();
  function setDraft(next: string | ((current: string) => string)) {
    if (connection.signal.aborted || ui.signal.aborted) return;
    if (typeof next === "string") buffer.save(next);
    else if (edit === buffer.version()) buffer.save(next(draft));
  }
  const [mode, setMode] = useState<InputMode>(() =>
    delivery.pending && delivery.pending !== "unreadable" ? delivery.pending.mode : "prompt",
  );
  const [picker, setPicker] = useState<"model" | "thinking" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [multiline, setMultiline] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commandPending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const composerSignal = useMemo(
    () => requestSignal(ui.signal, connection),
    [ui.signal, connection],
  );
  const busy = disabled || config.busy || delivery.busy || extensionCommand.busy || resolving;
  const configurable =
    !!config.configuration?.canConfigure &&
    config.supportsRequests &&
    !config.unconfirmed &&
    !busy &&
    !running;
  const alive = () => !ui.signal.aborted && !connection.signal.aborted;
  const inlineError =
    error ?? config.error ?? (delivery.pending ? null : delivery.error) ?? extensionCommand.error;
  // A frame scheduled by the async write can run before React removes the modal.
  // Restore focus in the close commit, and only for this composer's own trigger.
  const previousPicker = useRef(picker);
  useLayoutEffect(() => {
    const closed = previousPicker.current === "model" && picker === null;
    previousPicker.current = picker;
    if (!closed || composerSignal.aborted) return;
    const box = input.current;
    const active = document.activeElement;
    if (
      box?.getClientRects().length &&
      (active === document.body ||
        (active?.matches(".composer-model-control") && box.form?.contains(active)))
    )
      box.focus({ preventScroll: true });
  }, [picker, composerSignal]);
  function closePicker() {
    setPicker(null);
  }
  async function choose(item: ModelCatalogItem, command = false) {
    const problem = modelSelectionProblem(item);
    if (problem) {
      setError(problem);
      return;
    }
    if (await config.configure({ model: modelKey(item) }, command ? edit : undefined))
      closePicker();
  }
  const setThinkingOpen = useCallback((open: boolean) => {
    setPicker((previous) => {
      if (open) return "thinking";
      return previous === "thinking" ? null : previous;
    });
  }, []);
  function canChooseThinking() {
    if (!configurable) {
      setError("当前 Conversation 不能修改模型设置，请先读取配置并核对权限。");
      return false;
    }
    if (!config.model?.thinkingLevels.length) {
      setError("当前模型没有可配置的 Thinking 级别。");
      return false;
    }
    return true;
  }
  async function thinking(value: string, command = false) {
    if (!canChooseThinking()) return;
    const level = config.model?.thinkingLevels.find((item) => item === value);
    if (!level) {
      setError("当前模型不支持该 Thinking 级别。");
      return;
    }
    setError(null);
    if (await config.configure({ thinkingLevel: level }, command ? edit : undefined))
      setThinkingOpen(false);
  }
  async function submit(selectedMode: InputMode = mode) {
    if (
      disabled ||
      connection.operationSignal?.aborted ||
      edit !== buffer.version() ||
      buffer.needsAdoption() ||
      materials.blocked()
    )
      return;
    if (draft.trim() === "/model" && !delivery.pending && !extensionCommand.pending) {
      setPicker("model");
      return;
    }
    if (
      busy ||
      config.unconfirmed ||
      commandPending.current ||
      !draft.trim() ||
      delivery.pending ||
      extensionCommand.pending
    )
      return;
    const text = draft.trim();
    setError(null);
    if (text === "/thinking") {
      if (canChooseThinking()) setThinkingOpen(true);
      return;
    }
    if (text.startsWith("/model ")) {
      commandPending.current = true;
      setResolving(true);
      try {
        const item = await exactModel(
          connection,
          text.slice(7).trim(),
          requestSignal(ui.signal, connection),
        );
        if (alive()) await choose(item, true);
      } catch (reason) {
        if (alive()) setError(describeFailure(reason));
      } finally {
        commandPending.current = false;
        if (alive()) setResolving(false);
      }
      return;
    }
    if (text.startsWith("/thinking ")) {
      await thinking(text.slice(10).trim(), true);
      return;
    }
    if (text.startsWith("/")) {
      commandPending.current = true;
      setResolving(true);
      try {
        const handled = await dispatchExtensionCommand(
          connection,
          ui,
          text,
          config.currentTarget(),
          (call, title, effect) => extensionCommand.run(call, draft, title, effect),
        );
        if (!alive()) return;
        if (handled) {
          setDraft((current) => (current === draft ? "" : current));
          return;
        }
      } catch (reason) {
        if (alive()) setError(describeFailure(reason));
        return;
      } finally {
        commandPending.current = false;
        if (alive()) setResolving(false);
      }
    }
    if (
      edit === buffer.version() &&
      !materials.blocked() &&
      (await delivery.submit(config.currentTarget(), draft, selectedMode))
    )
      onSubmitted?.();
  }
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    // Measure wrapping at the compact width so expanding cannot make the
    // same text collapse again on the next ResizeObserver callback.
    const probe = document.createElement("textarea");
    probe.rows = 1;
    probe.setAttribute("aria-hidden", "true");
    probe.tabIndex = -1;
    probe.disabled = true;
    Object.assign(probe.style, {
      position: "absolute",
      visibility: "hidden",
      pointerEvents: "none",
      height: "0px",
      minHeight: "0px",
      overflow: "hidden",
    });
    element.parentElement?.append(probe);
    const update = () => {
      const width = element.clientWidth;
      if (!width) return;
      const form = element.closest("form")!;
      const actions = form.querySelector(".composer-actions")!;
      // The expanded grid stretches the actions container. Measure its visible
      // controls so both layouts use the same compact-width reference.
      const controls = Array.from(actions.children)
        .map((child) => child.getBoundingClientRect().width)
        .filter((width) => width > 0);
      const actionWidth =
        controls.reduce((sum, width) => sum + width, 0) +
        Math.max(0, controls.length - 1) * (parseFloat(getComputedStyle(actions).columnGap) || 0);
      const compactWidth =
        form.getBoundingClientRect().width <= 700
          ? width
          : Math.max(80, form.clientWidth - 24 - 44 - 8 - actionWidth);
      probe.style.width = `${compactWidth}px`;
      probe.value = draft;
      const style = getComputedStyle(element);
      const singleLine =
        parseFloat(style.lineHeight) +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom);
      setMultiline(
        draft.length > 0 && (probe.scrollHeight > singleLine + 1 || draft.includes("\n")),
      );
      const limit = Math.min(240, innerHeight * 0.28);
      element.style.overflowY = "hidden";
      element.style.height = "0px";
      const needed = Math.max(singleLine, element.scrollHeight) + 1;
      element.style.height = Math.min(Math.ceil(needed), limit) + "px";
      if (needed > limit) element.style.overflowY = "auto";
    };
    update();
    let lastWidth = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (lastWidth !== element.clientWidth) {
        lastWidth = element.clientWidth;
        update();
      }
    });
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      probe.remove();
      window.removeEventListener("resize", update);
    };
  }, [draft, expanded]);
  const cannotSend =
    materials.blocked() ||
    needsAdoption ||
    busy ||
    !!config.unconfirmed ||
    !draft.trim() ||
    !!delivery.pending ||
    !!extensionCommand.pending;
  const selectedModel = config.display?.model?.trim();
  const modelLabel = selectedModel || "选择模型";
  const separator = modelLabel.indexOf("/");
  return (
    <section className="composer flow" aria-label="Conversation 输入">
      {feedbackTarget &&
        delivery.feedback &&
        createPortal(
          <span key={delivery.feedback} data-sending={delivery.busy || undefined}>
            {delivery.feedback}
          </span>,
          feedbackTarget,
        )}
      {settingsTarget &&
        createPortal(
          <ConversationSettings
            compact
            ui={ui}
            connection={connection}
            config={config}
            disabled={busy}
            running={running}
          />,
          settingsTarget,
        )}
      {!disabled && !config.busy && (config.pending || config.refreshNeeded) && (
        <div role="status" className="flow compact">
          <span>
            {config.pending === "unreadable"
              ? "无法核实本页保留的配置请求。请在原连接中查看。"
              : config.pending
                ? "尚未确认配置是否保存。"
                : config.refreshNeeded === "saved"
                  ? "配置已保存，显示尚未更新。"
                  : "未能读取配置。"}
          </span>
          {config.pending !== "unreadable" && (
            <Button
              label={config.pending ? "查看保存结果" : "刷新配置"}
              variant="ghost"
              isDisabled={disabled}
              onClick={() => void config.reconcile()}
            />
          )}
        </div>
      )}
      {running &&
        !!draft.trim() &&
        !draft.trimStart().startsWith("/") &&
        !delivery.pending &&
        !extensionCommand.pending && (
          <div className="active-draft">
            {(["steer", "followUp"] as const).map((value) => (
              <button
                type="button"
                key={value}
                disabled={cannotSend}
                title={inputModeDescription[value]}
                onClick={() => {
                  input.current?.focus({ preventScroll: true });
                  void submit(value);
                }}
              >
                {inputModeLabel[value]}
              </button>
            ))}
          </div>
        )}
      {materials.editor && <Attachments editor={materials.editor} />}
      <form
        className="floating-composer"
        data-multiline={multiline || undefined}
        data-running={running || undefined}
        onSubmit={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          if (!running) void submit();
        }}
      >
        <div className="composer-mode">
          <MoreMenu
            label={`输入方式：${inputModeLabel[mode]}`}
            alignment="start"
            placement="above"
            icon={<ComposerIcon name="plus" />}
            items={[
              ...(disabled ? [] : materials.menu),
              ...(["prompt", "steer", "followUp"] as const).map((value) => ({
                label: inputModeLabel[value],
                description: inputModeDescription[value],
                onClick: () => setMode(value),
              })),
              ...(running
                ? [
                    {
                      label: "以 Steering 发送当前草稿",
                      description: "在下一次可介入时调整当前工作",
                      isDisabled: cannotSend,
                      onClick: () => {
                        void submit("steer");
                      },
                    },
                    {
                      label: "以 Follow-up 发送当前草稿",
                      description: "等待当前这轮结束后执行",
                      isDisabled: cannotSend,
                      onClick: () => {
                        void submit("followUp");
                      },
                    },
                  ]
                : []),
            ]}
          />
          {mode !== "prompt" && (
            <span className="composer-mode-mark" aria-hidden="true">
              {mode === "steer" ? "S" : "F"}
            </span>
          )}
        </div>
        <div className="composer-draft">
          <textarea
            ref={input}
            aria-label="消息或命令"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={1}
            placeholder={running ? "写下补充或后续任务…" : "输入消息或命令…"}
            autoComplete="off"
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.repeat &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                if (draft === "" && event.currentTarget.value === "") {
                  event.preventDefault();
                  if (
                    event.isTrusted &&
                    document.activeElement === event.currentTarget &&
                    event.currentTarget.getClientRects().length > 0 &&
                    !event.currentTarget.closest('[hidden], [inert], [aria-hidden="true"]') &&
                    !busy &&
                    !config.unconfirmed &&
                    !picker &&
                    !expanded &&
                    !composerSignal.aborted &&
                    !delivery.pending &&
                    !extensionCommand.pending &&
                    !commandPending.current &&
                    edit === buffer.version() &&
                    !buffer.needsAdoption() &&
                    !materials.blocked() &&
                    !overlayOpen()
                  )
                    retryNow?.(config.currentTarget());
                  return;
                }
                // While busy, keep ordinary drafts editable. Only an explicit
                // mode or a dedicated button can submit a second message.
                if (running && mode === "prompt") return;
                event.preventDefault();
                void submit();
              }
            }}
          />
        </div>
        <button
          type="button"
          className="composer-expand reader-action"
          aria-label="展开编辑"
          title="展开编辑"
          onClick={() => setExpanded(true)}
        >
          <ComposerIcon name="expand" />
        </button>
        <div className="composer-actions">
          <div className="composer-model-group">
            <button
              type="button"
              disabled={disabled}
              className="toolbar-choice composer-model-control"
              onClick={() => setPicker("model")}
              data-empty={!selectedModel || undefined}
              aria-haspopup="dialog"
              aria-label={selectedModel ? `选择模型：${modelLabel}` : modelLabel}
              title={modelLabel}
            >
              <span>{modelLabel.slice(separator + 1)}</span>
              {separator > 0 && <small>{modelLabel.slice(0, separator)}</small>}
              {!selectedModel && <UiIcon name="chevron" width={14} height={14} />}
            </button>
            <ThinkingPicker
              owner={input}
              levels={config.displayedLevels ?? []}
              current={config.display?.thinkingLevel}
              disabled={!configurable}
              open={picker === "thinking"}
              onOpenChange={setThinkingOpen}
              onChoose={(level) => {
                void thinking(level, draft.trim() === "/thinking");
              }}
              signal={composerSignal}
            />
          </div>
          {!running && delivery.handoff && !draft.trim() ? (
            <div className="composer-handoff" aria-hidden="true" />
          ) : (
            !running && (
              <Dictation
                compact
                key={JSON.stringify(config.currentTarget())}
                box={input}
                signal={composerSignal}
                enabled={
                  !busy &&
                  !config.unconfirmed &&
                  !delivery.pending &&
                  !extensionCommand.pending &&
                  !expanded
                }
                onText={setDraft}
              />
            )
          )}
          <div className="composer-primary-slot" ref={stopTarget}>
            {!running && !!draft.trim() && (
              <button
                type="submit"
                className="composer-primary"
                aria-label={sendLabel[mode]}
                title={sendLabel[mode]}
                disabled={cannotSend}
              >
                <ComposerIcon name="send" />
              </button>
            )}
          </div>
        </div>
      </form>
      <Dialog
        className="gui-modal"
        isOpen={expanded}
        onOpenChange={setExpanded}
        aria-label="展开编辑消息"
        width="min(960px, calc(100vw - 24px))"
      >
        <div className="dialog-content flow composer-editor">
          <header className="pane-heading">
            <h2>编辑消息</h2>
            <button
              className="reader-action"
              type="button"
              aria-label="收起编辑"
              onClick={() => setExpanded(false)}
            >
              <ComposerIcon name="close" />
            </button>
          </header>
          <TextArea
            label="消息草稿"
            isLabelHidden
            value={draft}
            onChange={setDraft}
            rows={6}
            placeholder="输入消息或命令…"
          />
          <div className="actions">
            <Button
              label="完成编辑"
              onClick={() => {
                setExpanded(false);
                input.current?.focus();
              }}
            />
          </div>
        </div>
      </Dialog>
      {inlineError && (
        <p role="alert" className="error-text">
          {inlineError}
        </p>
      )}
      {extensionCommand.result && (
        <details className="pending-input-original command-result">
          <summary>命令已返回 · {extensionCommand.result.original.title}</summary>
          <p className="muted">这里只确认命令返回；后续工作的状态请在所属页面核对。</p>
          <pre>{JSON.stringify(extensionCommand.result.operation.value, null, 2)}</pre>
          <p className="identifier">原请求 {extensionCommand.result.original.requestId}</p>
        </details>
      )}
      {extensionCommand.pending && (
        <div role="status" className="input-pending flow compact command-pending">
          {extensionCommand.pending === "unreadable" ? (
            <p>本地命令原请求不可读。请保留记录，当前已阻止重复提交。</p>
          ) : (
            <>
              <p>命令结果尚未确认，已保留原请求并阻止重复提交。</p>
              <details className="pending-input-original">
                <summary>原命令 · {extensionCommand.pending.title}</summary>
                <pre>{extensionCommand.pending.text}</pre>
                <p className="identifier">原请求 {extensionCommand.pending.requestId}</p>
              </details>
              <Button
                label="核对命令原请求"
                variant="ghost"
                isDisabled={disabled || extensionCommand.busy}
                onClick={() => {
                  setError(null);
                  void extensionCommand.check().then((acceptedText) => {
                    if (alive() && acceptedText !== undefined)
                      setDraft((current) => (current === acceptedText ? "" : current));
                  });
                }}
              />
            </>
          )}
        </div>
      )}
      {needsAdoption && (
        <section className="draft-adoption" role="status">
          <p>草稿含已送达的消息。请先修改或确认保留。</p>
          <Button
            label="保留为新草稿"
            variant="ghost"
            onClick={() => {
              buffer.adopt();
              input.current?.focus();
            }}
          />
        </section>
      )}
      {delivery.pending && (!delivery.busy || delivery.checking) && (
        <section aria-label="待确认的消息" className="input-pending flow compact">
          {delivery.pending === "unreadable" ? (
            <p>本地待核对记录不可读。请保留原记录，当前已阻止重复提交。</p>
          ) : (
            <>
              <p>
                {delivery.recovery === "checking"
                  ? "正在确认这条消息是否送达…"
                  : "暂时无法确认是否送达，消息已保留。"}
              </p>
              <details className="pending-input-original">
                <summary>
                  {inputModeLabel[delivery.pending.mode]} · 「{delivery.pending.text.slice(0, 32)}
                  {delivery.pending.text.length > 32 ? "…" : ""}」
                </summary>
                <pre>{delivery.pending.text}</pre>
                <p className="identifier">请求 {delivery.pending.requestId}</p>
                {delivery.error && <p className="muted">{delivery.error}</p>}
              </details>
              {delivery.pending.receiptId || delivery.pending.target ? (
                <Button
                  label={delivery.checking ? "正在查看发送状态…" : "查看发送状态"}
                  variant="ghost"
                  isDisabled={busy}
                  onClick={() => {
                    void delivery.check();
                  }}
                />
              ) : (
                <p className="muted">原记录缺少提交时的运行绑定，请保留原请求记录。</p>
              )}
            </>
          )}
        </section>
      )}
      {!disabled && picker === "model" && (
        <ConversationModelPicker
          key={JSON.stringify(target)}
          currentModel={config.configuration?.current?.model}
          changing={config.busy}
          currentIssue={
            config.busy
              ? null
              : config.pending
                ? "请关闭选单，在输入区查看保存结果。"
                : (config.error ?? (running ? "对话运行中，结束后可切换模型。" : null))
          }
          connection={connection}
          ui={ui}
          close={closePicker}
          choose={(item) => choose(item, draft.trim() === "/model")}
          disabled={!configurable}
        />
      )}
    </section>
  );
}
