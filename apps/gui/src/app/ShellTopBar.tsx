import { Activity, createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { UiContext } from "@pakka/webui-sdk";
import type { OpenView } from "../host/registry.js";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Button } from "@astryxdesign/core/Button";
import { UiIcon } from "../sdk/icons.js";
import { BrandMark } from "../ui/BrandMark.js";
import { describeModpack } from "../features/fleet/modpack-status.js";
import { useFleet } from "../features/fleet/FleetContext.js";
import { nodeHealthTone, shortNodeBadge, useFleetUi } from "../features/fleet/FleetUiContext.js";
import "./shell-top.css";

type Slots = { activeUi?: UiContext; title: HTMLElement | null; actions: HTMLElement | null };
export const ShellTopSlotContext = createContext<Slots>({ title: null, actions: null });
/** Background instances remain mounted; only the selected instance can own shell slots. */
export function ShellConversationSlots({
  ui,
  title,
  children,
}: {
  ui: UiContext;
  title: ReactNode;
  children: ReactNode;
}) {
  const slots = useContext(ShellTopSlotContext);
  return (
    <Activity mode={slots.activeUi === ui ? "visible" : "hidden"}>
      {slots.title && createPortal(title, slots.title)}
      {slots.actions && createPortal(children, slots.actions)}
    </Activity>
  );
}
export function ShellTopBar({
  active,
  lastResource,
  mobile,
  collapsed,
  toggle,
  select,
  titleRef,
  actionsRef,
}: {
  active?: OpenView;
  lastResource?: OpenView;
  mobile: boolean;
  collapsed: boolean;
  toggle(): void;
  select(id: string): void;
  titleRef(node: HTMLDivElement | null): void;
  actionsRef(node: HTMLDivElement | null): void;
}) {
  const fleet = useFleet(),
    fleetUi = useFleetUi();
  const node = fleet.nodes.find((n) => n.nodeId === fleet.activeNodeId);
  const reading = active?.plugin === "conversations" && active.view === "history";
  const name = node ? node.alias || node.displayName : "";
  const mods = describeModpack(node?.modpack);
  const hostControl = (
    <Button
      className="shell-host-pill"
      variant="ghost"
      aria-label={
        fleet.rosterIssue
          ? "主机与连接 · 本机登记待核对"
          : node
            ? `切换 Pakka 主机（当前 ${name}）`
            : "配对 Pakka 主机"
      }
      tooltip={fleet.rosterIssue || name || "配对 Pakka 主机"}
      onClick={() => fleetUi.openOverlay(node || fleet.rosterIssue ? "roster" : "pair")}
      label={name || "配对 Pakka 主机"}
    >
      <span className="shell-host-pill-inner">
        {node && <span className="fleet-dot" data-tone={nodeHealthTone(node)} />}
        <span className="shell-host-name">{name || "+ 配对"}</span>
        <span className="shell-host-short">{node ? shortNodeBadge(name) : "+ 配对"}</span>
        {fleet.rosterIssue && <span aria-hidden="true">· 待核</span>}
        {!fleet.rosterIssue && node?.rttMs != null && (
          <span className="shell-host-latency">· {Math.round(node.rttMs)}ms</span>
        )}
      </span>
    </Button>
  );
  const modsControl = node?.status === "connected" && (
    <IconButton
      className="shell-mods"
      variant="ghost"
      label={`Mods 模组 · ${mods.text}`}
      onClick={() => fleetUi.openOverlay("modpack")}
      icon={
        <>
          <UiIcon name="code" />
          {mods.tone === "warn" && <span className="shell-warning-dot" />}
        </>
      }
    />
  );
  return (
    <header className="shell-top-bar" data-reading={reading ? "true" : "false"}>
      <IconButton
        label={mobile ? "打开工作区导航" : collapsed ? "展开侧栏" : "收起侧栏"}
        variant="ghost"
        icon={<UiIcon name="menu" strokeWidth="1.65" />}
        onClick={toggle}
      />
      {reading && hostControl}
      <div className="shell-top-title" ref={titleRef} hidden={!reading} />
      {!reading && (
        <div className="shell-breadcrumb">
          {active ? (
            <>
              <span>
                {active.placement === "settings"
                  ? "设置"
                  : active.ui.resource
                    ? "工作页"
                    : "工作台"}
              </span>
              <UiIcon name="chevron" />
              <strong title={active.title}>{active.title}</strong>
            </>
          ) : (
            <>
              <BrandMark />
              <strong>Pakka</strong>
            </>
          )}
        </div>
      )}
      <div className="shell-reading-tools" hidden={!reading}>
        {reading && modsControl}
        <div className="shell-top-actions" ref={actionsRef} />
      </div>
      <div className="shell-host-controls" hidden={reading}>
        {!reading && lastResource && lastResource.id !== active?.id && (
          <Button
            className="shell-return"
            variant="ghost"
            label={
              lastResource.plugin === "conversations" && lastResource.view === "history"
                ? "返回对话"
                : "返回工作页"
            }
            onClick={() => select(lastResource.id)}
          />
        )}
        {!reading && hostControl}
        {!reading && modsControl}
      </div>
    </header>
  );
}
export function ShellStage({
  active,
  children,
  ...props
}: Omit<Parameters<typeof ShellTopBar>[0], "titleRef" | "actionsRef"> & { children: ReactNode }) {
  const [title, setTitle] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  return (
    <ShellTopSlotContext value={{ activeUi: active?.ui, title, actions }}>
      <div
        className="workspace-stage"
        data-reading={active?.plugin === "conversations" && active.view === "history"}
      >
        <ShellTopBar {...props} active={active} titleRef={setTitle} actionsRef={setActions} />
        {children}
      </div>
    </ShellTopSlotContext>
  );
}
