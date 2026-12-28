import { useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { AgentRef, PocketDirectoryView } from "@pakka/protocol/pocket";
import type { UiContext } from "@pakka/webui-sdk";
import { UiIcon } from "../sdk/icons.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../integrations/pakka/connection.js";
import "./directory-field.css";

function FolderIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      <path d="M3 8h18" />
    </svg>
  );
}
const basename = (path: string) =>
  path
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .at(-1) || path;
function breadcrumbs(path: string) {
  const root = path.match(/^(?:[a-zA-Z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?|\/)/u)?.[0];
  if (!root) return [{ label: path, path }];
  const separator = path.includes("\\") ? "\\" : "/";
  let current = root.replace(/[\\/]+$/u, "");
  return [
    { label: root, path: root },
    ...path
      .slice(root.length)
      .split(/[\\/]/u)
      .filter(Boolean)
      .map((label) => {
        current += separator + label;
        return { label, path: current };
      }),
  ];
}

/** Selection updates the form draft; explicit folder creation writes to the connected host. */
export function DirectoryField({
  ui,
  connection,
  target,
  value,
  onChange,
  disabled,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  target?: AgentRef;
  value: string;
  onChange(path: string): void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PocketDirectoryView | null>(null);
  const [address, setAddress] = useState("");
  const locationInput = useRef<HTMLInputElement>(null);
  // Preserve the editable address and caret. When browsing, show the leaf on
  // narrow screens; breadcrumbs and the selection below retain the full path.
  useEffect(() => {
    const input = locationInput.current;
    if (view && input && document.activeElement !== input) input.scrollLeft = input.scrollWidth;
  }, [view]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creationUnknown, setCreationUnknown] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const entry = useRef<HTMLButtonElement>(null);
  const trail = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = trail.current;
    if (!node) return;
    const align = () => {
      node.scrollLeft = node.scrollWidth;
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(node);
    return () => observer.disconnect();
  }, [view?.path, open]);
  useEffect(
    () => () => pending.current?.abort(),
    [connection, target?.sessionId, target?.conversationId, target?.incarnation],
  );
  const close = () => {
    if (creating) return;
    pending.current?.abort();
    pending.current = null;
    setOpen(false);
    setBusy(false);
    entry.current?.focus();
  };
  async function browse(path: string, back = false, reset = false) {
    if (disabled) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), controller.signal]);
    setBusy(true);
    setError(null);
    setFolderName(null);
    setCreateError(null);
    setCreationUnknown(false);
    setNotice(null);
    try {
      const result = await connection.workbench.request(
        target
          ? { op: "directory.list", target, ...(path ? { path } : {}) }
          : { op: "creation.directories", ...(path ? { path } : {}) },
        { signal },
      );
      if (result.kind !== "directories" && result.kind !== "creation.directories")
        throw new Error("未收到目录列表。");
      if (signal.aborted || pending.current !== controller) return;
      if (back) setHistory((rows) => rows.slice(0, -1));
      else if (!reset && view && view.path !== result.view.path)
        setHistory((rows) => [...rows, view.path].slice(-32));
      setView(result.view);
      setAddress(result.view.path);
      setFilter("");
    } catch (reason) {
      if (!signal.aborted && pending.current === controller)
        setError(describeFailure(reason, "read"));
    } finally {
      if (pending.current === controller) {
        setBusy(false);
        pending.current = null;
      }
    }
  }
  async function createFolder() {
    if (!view || !folderName?.trim() || busy || pending.current || creationUnknown || disabled)
      return;
    const parent = view.path,
      name = folderName.trim();
    if (
      name === "." ||
      name === ".." ||
      /[<>:"/\\\\|?*\x00-\x1f\x7f]/.test(name) ||
      /[. ]$/.test(name)
    ) {
      setCreateError("请输入单个文件夹名称，不含路径分隔符或特殊字符。");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), controller.signal]);
    setBusy(true);
    setCreating(true);
    setCreateError(null);
    setNotice(null);
    try {
      const result = await connection.workbench.request(
        target
          ? { op: "directory.create", target, input: { parent, name } }
          : { op: "creation.directory.create", input: { parent, name } },
        { signal },
      );
      if (signal.aborted || pending.current !== controller) return;
      if (result.kind !== "directory.created") throw new Error("未收到创建结果。");
      setCreating(false);
      pending.current = null;
      await browse(result.path);
      if (!signal.aborted) setNotice(`已创建文件夹“${name}”。`);
    } catch (reason) {
      if (!signal.aborted && pending.current === controller) {
        const failure = reason as { code?: string; outcome?: string };
        const unknown = failure.outcome !== "denied";
        setCreationUnknown(unknown);
        setCreateError(
          unknown
            ? "创建结果尚未确认。请刷新目录核对；系统不会自动重试。"
            : failure.code === "CONFLICT"
              ? "此位置已存在同名文件或文件夹，请换一个名称。"
              : failure.code === "INVALID_REQUEST" || failure.code === "UNSUPPORTED"
                ? "名称无效，或主机版本尚不支持新建文件夹。"
                : "无法创建文件夹，请检查当前位置的写入权限。",
        );
      }
    } finally {
      setCreating(false);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  const directories = (view?.directories ?? []).filter((path) =>
    basename(path).toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  return (
    <div className="directory-field">
      <TextInput
        label="工作目录（Pakka 主机）"
        value={value}
        onChange={onChange}
        isDisabled={disabled}
        autoComplete="off"
        controlClassName="touch-control"
      />
      <button
        ref={entry}
        type="button"
        className="directory-browse"
        title="选择目录"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          setView(null);
          setHistory([]);
          setFilter("");
          setAddress(value);
          void browse(value, false, true);
        }}
      >
        <FolderIcon />
        <span>选择目录</span>
        <UiIcon name="chevron" />
      </button>
      <Dialog
        className="gui-modal"
        isOpen={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        aria-label="选择工作目录"
        width="min(780px, calc(100vw - 24px))"
        padding={0}
        maxHeight="calc(100dvh - 32px)"
      >
        <section className="directory-picker">
          <header className="directory-picker-heading">
            <div>
              <h2>选择工作目录</h2>
              <p>浏览运行 Pakka 的主机</p>
            </div>
            <button
              type="button"
              className="directory-icon"
              aria-label="关闭目录选择"
              disabled={creating}
              onClick={close}
            >
              <svg
                viewBox="0 0 24 24"
                width="24"
                height="24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>
          <div className="directory-address">
            <button
              type="button"
              className="directory-icon directory-back"
              aria-label="返回上一位置"
              disabled={busy || !history.length}
              onClick={() => void browse(history.at(-1)!, true)}
            >
              <UiIcon name="chevron" />
            </button>
            <button
              type="button"
              className="directory-icon directory-up"
              aria-label="上级目录"
              disabled={busy || !view?.parent}
              onClick={() => void browse(view!.parent!)}
            >
              <UiIcon name="chevron" />
            </button>
            <input
              ref={locationInput}
              aria-label="目录路径"
              disabled={creating}
              value={address}
              autoComplete="off"
              spellCheck={false}
              placeholder="粘贴主机上的完整路径"
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  void browse(address.trim());
                }
              }}
            />
            <button
              type="button"
              className="directory-go"
              disabled={busy || !address.trim()}
              onClick={() => void browse(address.trim())}
            >
              前往
            </button>
          </div>
          <div className="directory-path-actions">
            {view && (
              <nav ref={trail} className="directory-breadcrumbs" aria-label="当前位置">
                {breadcrumbs(view.path).map((part, index) => (
                  <span key={part.path}>
                    {index > 0 && <UiIcon name="chevron" />}
                    <button
                      type="button"
                      disabled={busy}
                      aria-current={part.path === view.path ? "location" : undefined}
                      title={part.path}
                      onClick={() => void browse(part.path)}
                    >
                      {part.label}
                    </button>
                  </span>
                ))}
              </nav>
            )}
            <div className="directory-create-toolbar">
              <Button
                label="新建文件夹"
                variant="secondary"
                isDisabled={disabled || busy || !view || !!error || address !== view.path}
                onClick={() => {
                  setFolderName("");
                  setCreateError(null);
                  setCreationUnknown(false);
                  setNotice(null);
                }}
              />
              {notice && <span role="status">{notice}</span>}
            </div>
          </div>
          {folderName !== null && (
            <div
              className="directory-create-form"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  void createFolder();
                }
              }}
            >
              <TextInput
                label="文件夹名称"
                value={folderName}
                onChange={setFolderName}
                isDisabled={creating || creationUnknown}
                hasAutoFocus
                autoComplete="off"
              />
              <p>在当前显示的位置立即创建；取消选择目录不会删除已创建的文件夹。</p>
              {createError && <p role="alert">{createError}</p>}
              <div className="directory-picker-actions">
                <Button
                  label="取消新建"
                  variant="ghost"
                  isDisabled={creating}
                  onClick={() => setFolderName(null)}
                />
                {creationUnknown ? (
                  <Button label="刷新目录核对" onClick={() => void browse(view!.path)} />
                ) : (
                  <Button
                    label={creating ? "正在创建…" : "创建并进入"}
                    isDisabled={busy || !folderName.trim()}
                    onClick={() => void createFolder()}
                  />
                )}
              </div>
            </div>
          )}
          <div className="directory-picker-body">
            <aside className="directory-locations" aria-label="常用位置">
              <p>位置</p>
              <button type="button" disabled={busy} onClick={() => void browse("")}>
                <FolderIcon />
                <span>获准位置</span>
              </button>
              {view?.roots.map((path) => (
                <button
                  type="button"
                  key={path}
                  disabled={busy}
                  title={path}
                  aria-current={path === view.path ? "location" : undefined}
                  onClick={() => void browse(path)}
                >
                  <FolderIcon />
                  <span>
                    {/^[a-z]:[\\/]?$/iu.test(path) || path === "/" ? path : basename(path)}
                  </span>
                </button>
              ))}
            </aside>
            <div className="directory-contents">
              <div className="directory-filter">
                <UiIcon name="search" />
                <input
                  aria-label="筛选当前目录"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="筛选当前目录"
                />
                <span>{view ? `${directories.length}${view.truncated ? "+" : ""} 个` : ""}</span>
              </div>
              {error && (
                <div className="directory-error" role="alert">
                  <UiIcon name="error" />
                  <div>
                    <strong>无法打开此目录</strong>
                    <p>检查路径是否存在，以及 Pakka 是否有权访问。</p>
                    <details>
                      <summary>查看原因</summary>
                      <p>{error}</p>
                    </details>
                  </div>
                </div>
              )}
              <div className="directory-list" role="region" aria-label="子目录" aria-busy={busy}>
                {busy ? (
                  <p className="directory-empty" role="status">
                    <UiIcon name="spinner" />
                    {creating ? "正在创建文件夹…" : "正在读取目录…"}
                  </p>
                ) : (
                  directories.map((path) => (
                    <button
                      type="button"
                      className="directory-row"
                      key={path}
                      title={path}
                      onClick={() => void browse(path)}
                    >
                      <FolderIcon />
                      <span>{basename(path)}</span>
                      <UiIcon name="chevron" />
                    </button>
                  ))
                )}
                {!busy && view && !error && directories.length === 0 && (
                  <p className="directory-empty">
                    {filter ? "没有匹配的子目录" : "此目录没有可浏览的子目录"}
                  </p>
                )}
              </div>
              {view?.truncated && (
                <p className="directory-limit">仅显示部分目录。可在上方输入完整路径继续定位。</p>
              )}
            </div>
          </div>
          <footer className="directory-picker-footer">
            <div className="directory-selection">
              <span>将选择</span>
              <strong title={view?.path}>{view?.path ?? "请选择一个可访问的目录"}</strong>
              <small>确认后回到表单，保存时生效</small>
            </div>
            <div className="directory-picker-actions">
              <Button label="取消" variant="ghost" isDisabled={creating} onClick={close} />
              <Button
                label="选择此目录"
                isDisabled={disabled || busy || !view || !!error || address !== view.path}
                onClick={() => {
                  if (view) {
                    onChange(view.path);
                    close();
                  }
                }}
              />
            </div>
          </footer>
        </section>
      </Dialog>
    </div>
  );
}
