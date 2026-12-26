import type { MouseEvent, ReactNode } from "react";
import { Glyph } from "./Controls.js";
import { labels, type Zone, type Entry, type Group } from "./catalog.js";
import { HOME_HREF } from "../../host/links.js";
import { BrandMark } from "../../ui/BrandMark.js";
import { UiIcon } from "../../sdk/icons.js";
import { useFleet } from "../../features/fleet/FleetContext.js";
import { useFleetUi } from "../../features/fleet/FleetUiContext.js";
export function RailTrack({
  zones,
  openedCount,
  zone,
  setChoice,
  person,
  home,
  openAccount,
  dismiss,
}: {
  zones: readonly Zone[];
  openedCount: number;
  zone: Zone;
  setChoice(z: Zone): void;
  person?: string;
  home(e: MouseEvent<HTMLAnchorElement>): void;
  openAccount(): void;
  dismiss?: () => void;
}) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  return (
    <nav className="rail-track" aria-label="导航分区">
      <a
        className="rail-brand"
        href={HOME_HREF}
        title="Pakka 首页"
        aria-label="Pakka 首页"
        onClick={home}
      >
        <BrandMark />
      </a>
      <span className="rail-divider" aria-hidden="true" />
      {zones.map((z) => (
        <button
          type="button"
          key={z}
          aria-label={labels[z]}
          title={labels[z]}
          aria-pressed={z === zone}
          onClick={() => setChoice(z)}
        >
          <Glyph name={z} />
          {z === "opened" && openedCount > 0 && <b className="rail-count">{openedCount}</b>}
        </button>
      ))}
      <button
        type="button"
        className="rail-inbox-btn"
        aria-label={
          fleet.totalUnread > 0
            ? `跨主机关注收件箱（${fleet.totalUnread} 条未读）`
            : "跨主机关注收件箱"
        }
        title="跨主机关注收件箱与快速投递"
        onClick={() => {
          dismiss?.();
          fleetUi.openOverlay("inbox");
        }}
      >
        <UiIcon name="thought" />
        {fleet.totalUnread > 0 && <b className="rail-unread-badge">{fleet.totalUnread}</b>}
      </button>
      <span className="rail-divider" aria-hidden="true" />
      <button
        type="button"
        className="rail-account"
        aria-label={person ? `${person} · 已连接 · 账户菜单` : "登录与连接"}
        title={person ?? "登录与连接"}
        onClick={openAccount}
      >
        <span>{Array.from(person ?? "P")[0]}</span>
        <i data-online={!!person} />
      </button>
    </nav>
  );
}
export function RailRow({
  e,
  current,
  hint,
  badge,
  action,
  visit,
  hold,
}: {
  e: Entry;
  current: boolean;
  hint?: string;
  badge?: string;
  action?: { title: string; label: string; run(): void };
  visit(entry: Entry, event: MouseEvent<HTMLAnchorElement>): void;
  hold: boolean;
}) {
  return (
    <div key={e.key} className="rail-row" data-current={current || undefined}>
      {e.run ? (
        <button
          type="button"
          className="rail-entry-action"
          onClick={() => void e.run?.()}
          title={[e.title, hint].filter(Boolean).join(" · ")}
        >
          <Glyph name={e.icon} />
          <span>
            {e.title}
            {hint && <small>{hint}</small>}
          </span>
        </button>
      ) : (
        <a
          href={e.address}
          onClick={(event) => visit(e, event)}
          aria-current={current ? "page" : undefined}
          title={[e.title, hint].filter(Boolean).join(" · ")}
        >
          <Glyph name={e.icon} />
          <span>
            {e.title}
            {hint && <small>{hint}</small>}
          </span>
        </a>
      )}
      {badge && <small className="rail-status">{badge}</small>}
      {action && (
        <button
          type="button"
          className={hold ? "rail-end show" : "rail-end"}
          title={action.title}
          aria-label={action.label}
          onClick={action.run}
        >
          <Glyph name={hold ? "trash" : "more"} />
        </button>
      )}
    </div>
  );
}
export function RailGroups({
  groups,
  foldable,
  scope,
  collapsed,
  fold,
  searching,
  row,
}: {
  groups: Group[];
  foldable(g: Group): boolean;
  scope: string;
  collapsed: Set<string>;
  fold(v: Set<string>): void;
  searching: boolean;
  row(e: Entry): ReactNode;
}) {
  return (
    <>
      {groups.map((g) => {
        const k = `${scope}:${g.key}`,
          canFold = foldable(g),
          closed = canFold && collapsed.has(k) && !searching;
        return (
          <section key={g.key}>
            {canFold && (
              <button
                type="button"
                className="rail-group"
                aria-expanded={!closed}
                disabled={searching}
                onClick={() => {
                  const n = new Set(collapsed);
                  if (n.has(k)) n.delete(k);
                  else n.add(k);
                  fold(n);
                }}
              >
                <Glyph name="down" />
                <strong>{g.title}</strong>
                <small>{g.entries.length}</small>
              </button>
            )}
            {!canFold && <h3 className="rail-group-title">{g.title}</h3>}
            {!closed && g.entries.map((e) => row(e))}
          </section>
        );
      })}
    </>
  );
}
