import {
  useEffect,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import type { ViewTarget } from "@pakka/webui-sdk";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { IconButton } from "@astryxdesign/core/IconButton";
import { InstanceView } from "../host/InstanceView.js";
import type { UiRegistry } from "../host/registry.js";
import {
  useIdentityControls,
  type LoginCredential,
} from "../features/identity/IdentityControls.js";
import type { usePakkaConnection } from "../features/identity/usePakkaConnection.js";
import { HOME_HREF } from "../host/links.js";
import { useViewNavigation } from "./useViewNavigation.js";
import {
  appearanceMode,
  useAppearance,
} from "../features/settings/appearance.js";
import "./palettes.css";
import { NoticeViewport } from "./NoticeViewport.js";
import { WorkspaceNavigation } from "./WorkspaceNavigation.js";
import { BrandMark } from "../ui/BrandMark.js";
import { HomeView } from "./HomeView.js";
import { useFleet } from "../features/fleet/FleetContext.js";
import {
  FleetUiProvider,
  nodeHealthTone,
  useFleetUi,
} from "../features/fleet/FleetUiContext.js";
import {
  FleetExperienceOverlays,
  MobileCompanionBar,
} from "../features/fleet/FleetExperience.js";
import "./workspace.css";

const narrow = matchMedia("(max-width:760px)");
const watchWidth = (fn: () => void) => {
  narrow.addEventListener("change", fn);
  return () => narrow.removeEventListener("change", fn);
};
function MenuIcon() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
    >
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}
export function Application({
  registry,
  identity,
  initialCredential,
  refreshExtensions,
  prepareView,
}: {
  registry: UiRegistry;
  identity: ReturnType<typeof usePakkaConnection>;
  initialCredential?: LoginCredential;
  refreshExtensions(): Promise<void>;
  prepareView(target: ViewTarget): Promise<void>;
}) {
  const { preferences } = useAppearance();
  const themeMode = appearanceMode(preferences);
  const state = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const navigation = useViewNavigation(registry, state, prepareView);
  useEffect(() => {
    registry.setLocation(navigation.active);
  }, [registry, navigation.active, state.instances]);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    const current = state.instances.find(
      (view) => view.id === navigation.active,
    );
    document.title = current ? `${current.title} · Pakka` : "Pakka";
  }, [navigation.active, state.instances]);
  const mobile = useSyncExternalStore(watchWidth, () => narrow.matches);
  useEffect(() => {
    if (!mobile) setNavOpen(false);
  }, [mobile]);
  useEffect(() => {
    for (const icon of document.querySelectorAll<HTMLLinkElement>(
      "link[data-brand-icon]",
    )) {
      const mode = icon.dataset.brandIcon;
      if (themeMode === "system") {
        icon.media = `(prefers-color-scheme: ${mode})`;
      } else {
        icon.media = themeMode === mode ? "all" : "not all";
      }
    }
  }, [themeMode]);
  function linkClick(event: MouseEvent<HTMLAnchorElement>) {
    navigation.linkClick(event);
    if (
      !event.button &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    )
      setNavOpen(false);
  }
  function select(id: string) {
    navigation.select(id);
    setNavOpen(false);
  }
  const identityControls = useIdentityControls({
    ...identity,
    initialCredential,
  });
  return (
    <Theme theme={neutralTheme} mode={themeMode}>
      <FleetUiProvider>
        <ApplicationShell
          registry={registry}
          state={state}
          navigation={navigation}
          mobile={mobile}
          navOpen={navOpen}
          setNavOpen={setNavOpen}
          linkClick={linkClick}
          select={select}
          identity={identity}
          identityControls={identityControls}
          refreshExtensions={refreshExtensions}
        />
      </FleetUiProvider>
    </Theme>
  );
}

function ApplicationShell({
  registry,
  state,
  navigation,
  mobile,
  navOpen,
  setNavOpen,
  linkClick,
  select,
  identity,
  identityControls,
  refreshExtensions,
}: {
  registry: UiRegistry;
  state: ReturnType<UiRegistry["getSnapshot"]>;
  navigation: ReturnType<typeof useViewNavigation>;
  mobile: boolean;
  navOpen: boolean;
  setNavOpen(open: boolean): void;
  linkClick(event: MouseEvent<HTMLAnchorElement>): void;
  select(id: string): void;
  identity: ReturnType<typeof usePakkaConnection>;
  identityControls: ReturnType<typeof useIdentityControls>;
  refreshExtensions(): Promise<void>;
}) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const activeNode =
    fleet.nodes.find((item) => item.nodeId === fleet.activeNodeId) ??
    fleet.nodes[0] ??
    null;
  return (
    <>
      <a className="skip-link" href="#main">
        跳到内容
      </a>
      <div className="workspace">
        <header className="mobile-workspace-heading">
          <IconButton
            className="icon-button"
            label="打开工作区导航"
            icon={<MenuIcon />}
            variant="ghost"
            onClick={() => setNavOpen(true)}
          />
          <a
            className="brand"
            href={HOME_HREF}
            onClick={linkClick}
            aria-label="Pakka 首页"
          >
            <BrandMark />
            <span>Pakka</span>
          </a>
          <button
            type="button"
            className="conversation-node-pill"
            style={{ marginLeft: "auto" }}
            onClick={() =>
              fleetUi.openOverlay(activeNode ? "roster" : "pair")
            }
          >
            {activeNode && (
              <span
                className="fleet-dot"
                data-tone={nodeHealthTone(activeNode)}
              />
            )}
            <span>
              {activeNode
                ? activeNode.alias || activeNode.displayName
                : "+ 配对"}
            </span>
          </button>
        </header>
        <WorkspaceNavigation
          key={identity.connection?.identity ?? "offline"}
          registry={registry}
          state={state}
          active={navigation.active}
          mobile={mobile}
          drawer={navOpen}
          dismiss={() => setNavOpen(false)}
          linkClick={linkClick}
          select={select}
          restore={navigation.restore}
          connection={identity.connection}
          account={(close) =>
            identityControls.controls(close, refreshExtensions)
          }
        />
        <main id="main" className="main" tabIndex={-1}>
          {!navigation.active && (
            <HomeView
              connection={identity.connection}
              busy={identity.busy}
              unavailable={navigation.unavailable}
              navigation={state.navigation}
              linkClick={linkClick}
              openLogin={identityControls.openLogin}
            />
          )}
          {state.instances.filter(view => view.placement !== "custom").map((view) => (
            <InstanceView
              key={view.id}
              view={view}
              registry={registry}
              active={navigation.active === view.id}
            />
          ))}
        </main>
        {state.instances.filter(view => view.placement === "custom").map(view => <InstanceView key={view.id} view={view} registry={registry} active />)}
        <NoticeViewport
          registry={registry}
          notices={state.notices}
          announcement={state.announcement}
        />
        <MobileCompanionBar activeView={navigation.active} />
      </div>
      <FleetExperienceOverlays />
      {identityControls.dialog}
    </>
  );
}
