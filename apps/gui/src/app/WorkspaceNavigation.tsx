import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { RegistrySnapshot, UiRegistry } from "../host/registry.js";
import type { PakkaConnection } from "../integrations/pakka/connection.js";
import { DeskDivider } from "../ui/DeskDivider.js";
import { RailTrack, RailRow, RailGroups } from "./rail/RailItems.js";
import { useCloseHandles } from "./rail/useCloseHandles.js";
import { Glyph, RailDialog } from "./rail/Controls.js";
import { GroupEditor, FolderEditor } from "./rail/Organize.js";
import { useDirectory } from "./rail/useDirectory.js";
import {
  catalog,
  labels,
  loadWork,
  organize,
  workspaceTarget,
  type Entry,
  type Zone,
  type Mode,
} from "./rail/catalog.js";
import { viewHref } from "../host/links.js";
import { useFleet } from "../features/fleet/FleetContext.js";
import {
  endpointKindLabel,
  nodeHealthTone,
  useFleetUi,
} from "../features/fleet/FleetUiContext.js";
import { endpointKind } from "../features/fleet/roster.js";
import "./rail/sidebar.css";
type Ticket = NonNullable<ReturnType<UiRegistry["reopenTicket"]>>;
type Props = {
  state: RegistrySnapshot;
  registry: UiRegistry;
  active: string | null;
  connection: PakkaConnection | null;
  account(close: () => void): ReactNode;
  mobile: boolean;
  drawer: boolean;
  dismiss(): void;
  select(id: string): void;
  linkClick(e: MouseEvent<HTMLAnchorElement>): void;
  restore(
    ticket: Ticket,
    foreground: boolean,
    allowed: () => boolean,
  ): Promise<string | null>;
};
type Overlay =
  | { type: "search" | "account" }
  | { type: "folder" | "group"; key: string };
export function WorkspaceNavigation({
  state,
  registry,
  active,
  connection,
  account,
  mobile,
  drawer,
  dismiss,
  select,
  linkClick,
  restore,
}: Props) {
  const [choice, setChoice] = useState<Zone>(
      connection ? "library" : "settings",
    ),
    [libraryMode, setLibrary] = useState<Mode>("folder"),
    [openMode, setOpen] = useState<Mode>("work");
  const key = JSON.stringify([
    "pakka.page-groups",
    connection?.sessionId ?? null,
    connection?.person.id ?? null,
  ]);
  const [work, setWork] = useState(() => loadWork(key)),
    [collapsed, fold] = useState<Set<string>>(() => new Set()),
    [query, search] = useState(""),
    [benchSearch, filter] = useState("");
  const [overlay, show] = useState<Overlay | null>(null);
  const [undo, setUndo] = useState<{
    ticket: Ticket;
    entry: Entry;
    fallback: string;
    foreground: boolean;
    existing: Set<string>;
  } | null>(null);
  const scroller = useRef<HTMLDivElement>(null),
    positions = useRef(new Map<string, number>());
  const activePanel = !mobile || drawer;
  const directory = useDirectory(connection, activePanel);
  const all = catalog(state, directory.data),
    workspace = state.navigation.find(
      (v) =>
        v.plugin === workspaceTarget.plugin && v.view === workspaceTarget.view,
    );
  const zones = (["library", "opened", "bench", "settings"] as const).filter(
    (z) =>
      z === "opened" ||
      (z === "library" && !!workspace) ||
      (z === "bench" && all.bench.length) ||
      (z === "settings" && all.settings.length),
  );
  const zone = zones.includes(choice) ? choice : (zones[0] ?? "opened"),
    mode = zone === "library" ? libraryMode : openMode;
  const entries = all[zone],
    matches = (e: Entry, q: string) =>
      q
        .trim()
        .toLowerCase()
        .split(/\s+/u)
        .every((k) =>
          [e.title, e.source, e.plugin, e.session]
            .join(" ")
            .toLowerCase()
            .includes(k),
        );
  const titleCounts = new Map<string, number>();
  for (const row of entries)
    titleCounts.set(row.title, (titleCounts.get(row.title) ?? 0) + 1);
  const filtered =
    zone === "bench" ? entries.filter((e) => matches(e, benchSearch)) : entries;
  const groups = organize(zone, filtered, mode, directory.data, work),
    scope = zone + ":" + mode;
  const { hold, manual, manage } = useCloseHandles(
    zone,
    activePanel,
    !!overlay,
  );
  const openActive = all.opened.find((e) => e.key === active);
  const shownUndo =
    undo &&
    (undo.ticket.available() || undo.ticket.rediscoverable) &&
    !all.opened.some(
      (e) =>
        (e.organizationKey ?? e.address) ===
          (undo.entry.organizationKey ?? undo.entry.address) &&
        !undo.existing.has(e.key),
    )
      ? undo
      : null;
  useEffect(() => {
    if (undo && !shownUndo) setUndo(null);
  }, [undo, shownUndo]);
  useLayoutEffect(() => {
    if (scroller.current)
      scroller.current.scrollTop = positions.current.get(scope) ?? 0;
  }, [scope, activePanel]);
  function visit(e: Entry, event: MouseEvent<HTMLAnchorElement>) {
    if (event.button || event.ctrlKey || event.shiftKey || event.metaKey)
      return;
    if (event.altKey) event.preventDefault();
    show(null);
    const id =
      e.instance?.id ?? all.opened.find((v) => v.address === e.address)?.key;
    if (id) {
      event.preventDefault();
      select(id);
    } else {
      linkClick(event);
      if (event.altKey) location.hash = e.address;
    }
    dismiss();
  }
  const undoEpoch = useRef(0);
  function closeEntry(e: Entry) {
    undoEpoch.current++;
    if (!e.instance) return;
    const ticket = registry.reopenTicket(e.key);
    if (!ticket) return;
    const foreground = e.key === active;
    registry.close(e.key);
    setUndo({
      ticket,
      entry: e,
      fallback: location.hash,
      foreground,
      existing: new Set(
        all.opened.filter((v) => v.key !== e.key).map((v) => v.key),
      ),
    });
  }
  function row(e: Entry, context: "panel" | "search" = "panel") {
    const isOpen = context === "panel" && zone === "opened",
      isFolder =
        context === "panel" &&
        zone === "library" &&
        !!e.row?.resourceId &&
        !!directory.data.personal;
    const current = isOpen
      ? e.key === active
      : openActive?.address === e.address;
    const duplicate = (titleCounts.get(e.title) ?? 0) > 1;
    let hint =
      duplicate && e.session
        ? (directory.data.sessions.find((s) => s.id === e.session)?.name ??
          e.session)
        : undefined;
    if (context === "search") hint = e.source ?? hint;
    else if (
      zone === "bench" &&
      all.bench.filter((x) => x.plugin === e.plugin).length === 1
    )
      hint = e.source;
    return (
      <RailRow
        key={e.key}
        e={
          e.run
            ? {
                ...e,
                run: async () => {
                  dismiss();
                  try {
                    await e.run!();
                  } catch {
                    registry.notice({
                      tone: "error",
                      message: "插件入口暂不可用，请刷新插件后再试。",
                    });
                  }
                },
              }
            : e
        }
        current={current}
        hint={hint}
        hold={hold}
        visit={visit}
        action={
          isOpen || isFolder
            ? {
                title: hold
                  ? "关闭页面"
                  : isOpen
                    ? "整理工作分组"
                    : "移入个人文件夹",
                label: hold ? `关闭${e.title}页面` : `整理 ${e.title}`,
                run: () =>
                  hold
                    ? closeEntry(e)
                    : show({ type: isOpen ? "group" : "folder", key: e.key }),
              }
            : undefined
        }
      />
    );
  }
  function setGroup(e: Entry, n: string | null) {
    const names =
      n && !work.names.includes(n) ? [...work.names, n] : work.names;
    const a = new Map(work.assignments);
    const address = e.organizationKey ?? e.address;
    a.delete(address);
    if (n) a.set(address, n);
    const next = { names, assignments: [...a].slice(-512) };
    setWork(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      registry.notice({
        tone: "warning",
        message: "分组已在当前页面生效，浏览器未能保存此偏好。",
      });
    }
    show(null);
  }
  const searchRows = [
    ...new Map(
      [...all.opened, ...all.library, ...all.bench, ...all.settings].map(
        (e) => [e.address, e],
      ),
    ).values(),
  ].filter((e) => matches(e, query));
  const edit =
    overlay && "key" in overlay
      ? (overlay.type === "group" ? all.opened : all.library).find(
          (e) => e.key === overlay.key,
        )
      : null;
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const activeNode =
    fleet.nodes.find((item) => item.nodeId === fleet.activeNodeId) ??
    fleet.nodes[0] ??
    null;
  const content = (
    <div className="rail-shell">
      <RailTrack
        zones={zones}
        zone={zone}
        setChoice={setChoice}
        person={connection?.person.name}
        home={(e) => {
          linkClick(e);
          dismiss();
        }}
        openAccount={() => show({ type: "account" })}
        dismiss={dismiss}
      />
      <div className="rail-content">
        {activeNode && (
          <div className="rail-host-bar">
            <button
              type="button"
              className="rail-host-switch"
              onClick={() => {
                dismiss();
                fleetUi.openOverlay("roster");
              }}
              title="切换连接的 Pakka 主机"
            >
              <span
                className="fleet-dot"
                data-tone={nodeHealthTone(activeNode)}
              />
              <span className="rail-host-name">
                {activeNode.alias || activeNode.displayName}
              </span>
              <span className="rail-host-rtt">
                {activeNode.activeEndpoint
                  ? endpointKindLabel(endpointKind(activeNode.activeEndpoint))
                  : "离线"}
                {activeNode.rttMs != null
                  ? ` · ${Math.max(1, Math.round(activeNode.rttMs))}ms`
                  : ""}
              </span>
            </button>
            <button
              type="button"
              className="rail-host-mod"
              onClick={() => {
                dismiss();
                fleetUi.openOverlay("modpack");
              }}
              title="查看当前主机 Modpack 模组对齐"
            >
              Mods
            </button>
          </div>
        )}
        <header>
          <h2>{labels[zone]}</h2>
          <button
            aria-label="搜索工作区"
            title="搜索工作区"
            onClick={() => {
              search("");
              show({ type: "search" });
            }}
          >
            <Glyph name="search" />
          </button>
          {mobile && (
            <button aria-label="关闭工作区导航" onClick={dismiss}>
              <Glyph name="close" />
            </button>
          )}
        </header>
        {(zone === "library" || zone === "opened") && (
          <div className="rail-mode">
            <span>分组</span>
            <Selector
              label="分组"
              isLabelHidden
              size="sm"
              presentation="adaptive"
              value={mode}
              options={[
                ...(zone === "opened"
                  ? [{ value: "work", label: "工作分组" }]
                  : []),
                { value: "folder", label: "个人文件夹" },
                { value: "session", label: "Session" },
              ]}
              onChange={(value) =>
                zone === "library"
                  ? setLibrary(value as Mode)
                  : setOpen(value as Mode)
              }
            />
          </div>
        )}
        {zone === "bench" && (
          <input
            className="rail-filter"
            type="search"
            aria-label="筛选工作台页面"
            placeholder="查找功能或插件"
            value={benchSearch}
            onChange={(e) => filter(e.target.value)}
          />
        )}
        <div
          ref={scroller}
          className="rail-scroll"
          onScroll={(e) =>
            positions.current.set(scope, e.currentTarget.scrollTop)
          }
        >
          <RailGroups
            groups={groups}
            scope={scope}
            collapsed={collapsed}
            fold={fold}
            searching={zone === "bench" && !!benchSearch.trim()}
            foldable={(g) =>
              zone !== "settings" &&
              (zone !== "bench" ||
                all.bench.filter((e) => e.plugin === g.key).length > 1)
            }
            row={row}
          />
          {!filtered.length && (
            <p className="rail-empty">
              {zone === "library"
                ? directory.loading
                  ? "正在读取对话…"
                  : directory.error || "暂无已加载对话"
                : zone === "opened"
                  ? "尚未打开页面"
                  : "没有匹配的页面"}
            </p>
          )}
          {zone === "library" && directory.error && (
            <button className="rail-text" onClick={directory.refresh}>
              重新读取对话目录
            </button>
          )}
        </div>
        <footer>
          {zone === "opened" ? (
            shownUndo ? (
              <>
                <span role="status">已关闭 {shownUndo.entry.title}</span>
                <button
                  onClick={() => {
                    const epoch = ++undoEpoch.current;
                    const allowed = () =>
                      epoch === undoEpoch.current &&
                      (!connection || !connection.signal.aborted);
                    void restore(
                      shownUndo.ticket,
                      shownUndo.foreground &&
                        location.hash === shownUndo.fallback,
                      allowed,
                    )
                      .catch(() => null)
                      .then((id) => {
                        if (!id && allowed())
                          registry.notice({
                            tone: "warning",
                            message: "原页面已不可用，请核对当前入口。",
                          });
                      });
                    setUndo(null);
                  }}
                >
                  撤销
                </button>
              </>
            ) : (
              <>
                <span>{mobile ? "整理已打开页面" : "按住 Alt 显示关闭"}</span>
                <button aria-pressed={manual} onClick={() => manage((v) => !v)}>
                  {manual ? "完成" : "管理"}
                </button>
              </>
            )
          ) : zone === "library" && workspace ? (
            <a
              href={viewHref(workspace)}
              onClick={(e) => {
                linkClick(e);
                dismiss();
              }}
            >
              管理 Session 与对话
            </a>
          ) : (
            <span>{entries.length} 个入口</span>
          )}
        </footer>
      </div>
    </div>
  );
  const contents = (
    <>
      {content}
      {overlay?.type === "account" && (
        <RailDialog label="账户与连接" close={() => show(null)}>
          {account(() => {
            show(null);
            dismiss();
          })}
        </RailDialog>
      )}
      {overlay?.type === "search" && (
        <RailDialog label="搜索工作区" close={() => show(null)}>
          <input
            autoFocus
            type="search"
            aria-label="搜索页面与对话"
            placeholder="搜索页面与对话"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="rail-options">
            {searchRows.slice(0, 80).map((e) => row(e, "search"))}
            {!searchRows.length && <p>没有匹配的页面</p>}
            {searchRows.length > 80 && <p>请继续输入以缩小范围。</p>}
          </div>
        </RailDialog>
      )}
      {edit && overlay?.type === "folder" && connection && (
        <FolderEditor
          key={edit.key}
          entry={edit}
          directory={directory.data}
          connection={connection}
          close={() => show(null)}
        />
      )}{" "}
      {edit && overlay?.type === "group" && (
        <GroupEditor
          entry={edit}
          work={work}
          current={new Map(work.assignments).get(
            edit.organizationKey ?? edit.address,
          )}
          apply={(n) => setGroup(edit, n)}
          close={() => show(null)}
        />
      )}
    </>
  );
  if (mobile)
    return drawer ? (
      <RailDialog
        label="工作区导航"
        drawer
        close={() => {
          if (manual) {
            manage(false);
            return;
          }
          show(null);
          dismiss();
        }}
      >
        {contents}
      </RailDialog>
    ) : null;
  return (
    <aside
      id="workspace-sidebar"
      className="sidebar rail-sidebar"
      aria-label="工作区导航"
    >
      <DeskDivider kind="sidebar" controls="workspace-sidebar" />
      {contents}
    </aside>
  );
}
