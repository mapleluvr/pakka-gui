import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { OverlaySearch } from "../../ui/OverlaySearch.js";
import { Button } from "@astryxdesign/core/Button";
import type { ModelCatalogItem } from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import { describeFailure, type PakkaConnection } from "../../integrations/pakka/connection.js";
import { UiIcon } from "../../sdk/icons.js";
import { modelKey, modelSelectionProblem, modelIdentityKey } from "./modelCatalog.js";
import { sameModel, type PersonalModelDefaults } from "../settings/usePersonalModelDefaults.js";
import { PickerDefaultAction } from "./PickerDefaultAction.js";
import { useModelHold } from "./useModelHold.js";
import { usePickerCatalog } from "./usePickerCatalog.js";
import "./model-picker.css";

function handlePickerShortcut(
  event: React.KeyboardEvent,
  input: HTMLInputElement | null,
  remember: (() => void) | undefined,
) {
  if (event.key !== "Enter" && event.key !== " ") return;
  const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
    event.stopPropagation();
    if (event.target !== input) event.preventDefault();
    return;
  }
  if ((event.key === "Enter" || event.target !== input) && (event.repeat || modified)) {
    event.preventDefault();
    event.stopPropagation();
    if (
      event.key === "Enter" &&
      !event.repeat &&
      event.ctrlKey !== event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      remember
    )
      remember();
  }
}

export function ModelPicker({
  connection,
  ui,
  close,
  choose,
  disabled,
  personal,
  currentModel,
  changing,
  currentIssue,
}: {
  connection: PakkaConnection;
  ui: UiContext;
  close(): void;
  choose(model: ModelCatalogItem): Promise<void>;
  disabled: boolean;
  personal?: PersonalModelDefaults;
  currentModel?: string;
  changing?: boolean;
  currentIssue?: string | null;
}) {
  const catalog = usePickerCatalog(connection, ui.signal);
  const { query, page, current, loading, offset, previous, next } = catalog;
  const [highlight, setHighlight] = useState<ModelCatalogItem>();
  const active = Math.max(0, highlight ? (page?.models.indexOf(highlight) ?? 0) : 0);
  const model = current?.models[active];
  const listing = catalog.listingFor(page?.models[active]);
  const [confirmation, setConfirmation] = useState<{
    item: ModelCatalogItem;
    version: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null),
    owner = useRef<HTMLSpanElement>(null),
    input = useRef<HTMLInputElement>(null);
  const listId = useId();
  useEffect(() => {
    // A workspace may keep the page mounted while hiding it. Its portal must not outlive that page's visibility.
    const marker = owner.current?.parentElement;
    if (!marker) return;
    if (marker.closest("[hidden]")) {
      close();
      return;
    }
    const observer = new MutationObserver(() => {
      if (marker.closest("[hidden]")) close();
    });
    for (let node: HTMLElement | null = marker; node; node = node.parentElement)
      observer.observe(node, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, [close]);
  useEffect(() => {
    input.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [page]);

  function focus(item?: ModelCatalogItem) {
    personal?.dismissSaved();
    setHighlight(item);
    setConfirmation(null);
    setError(null);
  }

  const confirm =
    confirmation &&
    confirmation.item === model &&
    confirmation.version === personal?.defaults?.version
      ? model
      : null;
  const canSet =
    !!personal?.defaults && !personal.busy && !personal.pending && current?.status === "ready";
  function remember(item: ModelCatalogItem, agreed = false) {
    if (!canSet || !personal?.defaults || !current?.models.includes(item)) return;
    focus(item);
    input.current?.focus({ preventScroll: true });
    if (sameModel(personal.defaults.model, item)) return;
    const problem = modelSelectionProblem(item);
    if (problem) {
      setError(problem);
      return;
    }
    const { thinkingLevel, version } = personal.defaults;
    const compatible = thinkingLevel === null || item.thinkingLevels.includes(thinkingLevel);
    if (!compatible && !(agreed && confirm === item)) {
      setConfirmation({ item, version });
      return;
    }
    catalog.apply(
      item,
      () =>
        void personal.save({
          model: { provider: item.provider, id: item.id },
          thinkingLevel: compatible ? thinkingLevel : null,
        }),
    );
  }
  const suppressClick = useModelHold(list, current, personal ? remember : undefined);
  function select(item: ModelCatalogItem) {
    if (disabled || !current?.models.includes(item)) return;
    focus(item);
    input.current?.focus({ preventScroll: true });
    const problem = modelSelectionProblem(item);
    if (problem) {
      setError(problem);
      return;
    }
    catalog.apply(
      item,
      () =>
        void choose(item).catch((reason) => {
          if (!ui.signal.aborted) setError(describeFailure(reason));
        }),
    );
  }

  function turn(to: number | null) {
    if (!current || to === null) return;
    focus();
    catalog.turn(to);
    input.current?.focus();
  }
  function restart(value: string) {
    focus();
    catalog.filter(value);
    input.current?.focus({ preventScroll: true });
  }
  const progress = changing
    ? "正在切换模型…"
    : catalog.checking
      ? "正在核对登录与目录…"
      : loading
        ? "正在读取模型目录…"
        : personal?.busy && personal.defaults
          ? "正在更新新对话默认…"
          : null;
  const notice =
    !changing &&
    (currentIssue || (personal && disabled && "当前对话暂不能切换模型，仍可设置新对话默认。"));
  // Feedback takes space from the list. Reveal its row after layout, including
  // the last result in a short window. Don't move the list while just scrolling.
  useLayoutEffect(() => {
    if (model && document.activeElement === input.current)
      list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [
    page,
    model,
    active,
    error,
    confirm,
    notice,
    personal?.error,
    personal?.pending,
    catalog.issue,
  ]);
  const showPins = personal && (page?.status === "ready" || (!page && loading));
  const offerDefault =
    canSet && current?.models.some((item) => !sameModel(item, personal?.defaults?.model ?? null));
  const showSaved =
    personal?.saved &&
    !personal.busy &&
    !personal.pending &&
    !personal.error &&
    model &&
    sameModel(personal.defaults?.model ?? null, model);
  return (
    <>
      <span hidden ref={owner} />
      <Dialog
        className="gui-modal"
        width="min(544px, calc(100vw - 24px))"
        maxHeight="calc(100dvh - 24px)"
        padding={0}
        isOpen
        onOpenChange={(open) => {
          if (!open) close();
        }}
        aria-label="选择模型"
      >
        <div
          className={personal ? "model-picker conversation-model-picker" : "model-picker"}
          onClickCapture={suppressClick}
          onKeyDownCapture={(e) =>
            handlePickerShortcut(
              e,
              input.current,
              model && personal ? () => remember(model) : undefined,
            )
          }
        >
          <header className="picker-header">
            <div className="picker-title">
              <h2>选择模型</h2>
              {personal && currentModel && <span title={currentModel}>当前：{currentModel}</span>}
              <IconButton
                className="picker-icon"
                label="关闭模型选择器"
                variant="ghost"
                icon={<UiIcon name="close" />}
                onClick={close}
              />
            </div>
            <OverlaySearch
              ref={input}
              label="搜索模型"
              isReadOnly={catalog.checking || catalog.stale}
              type="search"
              value={query}
              onChange={(value) => {
                if (!catalog.checking && !catalog.stale && value !== query) restart(value);
              }}
              placeholder="搜模型、提供商或登录方式"
              aria-description="可搜索名称、提供商、模型 ID 或登录方式"
              role="combobox"
              aria-expanded="true"
              aria-haspopup="grid"
              aria-controls={listId}
              aria-activedescendant={model ? `${listId}-${active}` : undefined}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  event.shiftKey
                )
                  return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  if (!current?.models.length) return;
                  const n = Math.max(
                    0,
                    Math.min(
                      current.models.length - 1,
                      active + (event.key === "ArrowDown" ? 1 : -1),
                    ),
                  );
                  focus(current.models[n]);
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (model) void select(model);
                }
              }}
            />
          </header>
          <div className="picker-results">
            <ul
              ref={list}
              id={listId}
              className="model-options"
              role="grid"
              aria-label="模型"
              aria-busy={loading}
            >
              {page?.models.map((item, index) => {
                const key = modelKey(item);
                const isCurrent = currentModel === key;
                const isDefault = !!personal?.defaults && sameModel(item, personal.defaults.model);
                const credential = catalog.label(item);
                return (
                  <li
                    key={modelIdentityKey(item)}
                    role="row"
                    aria-selected={index === active}
                    onFocus={() => {
                      if (current && index !== active) focus(item);
                    }}
                  >
                    <div role="gridcell" id={`${listId}-${index}`} className="picker-identity">
                      <button
                        type="button"
                        tabIndex={-1}
                        data-model={modelIdentityKey(item)}
                        title={`${key} · ${item.api}`}
                        aria-description={item.api}
                        disabled={!current || disabled}
                        onClick={() => void select(item)}
                      >
                        <span className="picker-name">
                          <strong>{item.name}</strong>
                          {isCurrent && (
                            <span className="picker-current">
                              <UiIcon name="check" width={15} height={15} />
                              当前
                            </span>
                          )}
                          {isDefault && <span className="picker-default">新对话默认</span>}
                          {credential && <span className="picker-auth">{credential}</span>}
                        </span>
                        <span className="picker-key">{key}</span>
                      </button>
                    </div>
                    {showPins && (
                      <div role="gridcell">
                        <button
                          type="button"
                          className="picker-pin"
                          aria-label={`${isDefault ? "已是新对话默认" : "设为新对话默认"}：${key}`}
                          title={
                            isDefault
                              ? "我的新对话默认模型"
                              : "设为新对话默认模型（Ctrl / ⌘ + Enter）"
                          }
                          aria-pressed={isDefault}
                          tabIndex={index === active ? 0 : -1}
                          disabled={!canSet || isDefault}
                          onClick={() => remember(item)}
                        >
                          <UiIcon name="pin" width={18} height={18} />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {catalog.error ? (
              <div className="picker-empty">
                <p role="alert" className="error-text">
                  {catalog.error}
                </p>
                <Button label="重新读取目录" onClick={() => restart(query)} />
              </div>
            ) : page && !page.models.length ? (
              <div className="picker-empty" role="status" aria-busy={loading}>
                <UiIcon name="search" />
                <strong>{catalog.emptyScope ?? "没有匹配的模型"}</strong>
                {catalog.missingBuiltin && !catalog.issue && (
                  <p>请核对模型 ID，或在「提供商与模型」刷新 Pi 目录。</p>
                )}
                {!catalog.emptyScope ? (
                  <Button
                    label="清空搜索"
                    variant="ghost"
                    isDisabled={catalog.checking}
                    onClick={() => restart("")}
                  />
                ) : !catalog.listed && !catalog.issue ? (
                  <p>
                    {connection.person.role === "admin"
                      ? "请在设置 → 提供商与模型中登录或配置 API Key。"
                      : "请联系主机管理员连接聊天模型。"}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="picker-feedback">
            {catalog.issue && (
              <p role="status" className="picker-notice">
                {catalog.issue}
              </p>
            )}
            {error && (
              <p role="alert" className="picker-notice error-text">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="picker-notice">
                {notice}
              </p>
            )}
            {personal && (
              <PickerDefaultAction
                personal={personal}
                confirm={confirm}
                onConfirm={() => confirm && remember(confirm, true)}
                onCancel={() => {
                  setConfirmation(null);
                  input.current?.focus();
                }}
              />
            )}
          </div>
          {catalog.stale ? (
            <div className="picker-account">
              <Button label="重新读取目录" variant="ghost" onClick={() => restart(query)} />
            </div>
          ) : (
            listing && (
              <div className="picker-account">
                <span role="status" title={listing.summary}>
                  {listing.summary}
                </span>
                <Button
                  variant="ghost"
                  label={catalog.listed ? "返回全部" : "核对在线列表"}
                  isDisabled={!current || changing || personal?.busy}
                  onClick={() => {
                    focus(model ?? highlight);
                    input.current?.focus({ preventScroll: true });
                    listing.toggle();
                  }}
                />
              </div>
            )
          )}
          <footer className="picker-footer">
            <div className="picker-hints">
              {model && !disabled ? (
                <span className="picker-keys">↑↓ 选择　Enter {personal ? "切换" : "确定"}</span>
              ) : (
                <span className="picker-keys">Esc 返回</span>
              )}
              {offerDefault && (
                <span>
                  <UiIcon name="pin" width={16} height={16} /> 设为新对话默认
                </span>
              )}
              {showSaved && (
                <span
                  className="picker-message"
                  role="status"
                  title={personal.message}
                  aria-label={personal.message}
                >
                  默认已保存
                </span>
              )}
              {progress && (
                <span role="status" className="picker-progress">
                  {progress}
                </span>
              )}
            </div>
            {page && (
              <div className="picker-nav">
                <span aria-live="polite">
                  {page.models.length
                    ? `${offset + 1}–${offset + page.models.length} / ${page.total}`
                    : "0 项"}
                </span>
                {(next !== null || previous !== null) && (
                  <>
                    <IconButton
                      label="上一页"
                      className="picker-icon picker-prev"
                      variant="ghost"
                      icon={<UiIcon name="chevron" />}
                      isDisabled={!current || previous === null}
                      onClick={() => turn(previous)}
                    />
                    <IconButton
                      label="下一页"
                      className="picker-icon"
                      variant="ghost"
                      icon={<UiIcon name="chevron" />}
                      isDisabled={!current || next === null}
                      onClick={() => turn(next)}
                    />
                  </>
                )}
              </div>
            )}
          </footer>
        </div>
      </Dialog>
    </>
  );
}
