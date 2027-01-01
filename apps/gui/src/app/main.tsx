import { lazy, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BuiltinWorkspace, useWorkspaceBinding } from "./useWorkspaceBinding.js";
import { workspaceOwner } from "../integrations/pakka/workspace.js";
import { createRoot } from "react-dom/client";
import { defineUiPlugin, type UiViewProps, type ViewTarget } from "@pakka/webui-sdk";
import { createUiRegistry, type UiRegistry } from "../host/registry.js";
import {
  modelSettings,
  presetSettings,
  hostVersionSettings,
  conversationProfiles,
  sessionSettings,
  extensionSettings,
  notificationSettings,
  appearanceSettings,
} from "../features/settings/plugin.js";
import {
  takeLoginCredential,
  usePakkaConnection,
} from "../features/identity/usePakkaConnection.js";
import { conversationReference } from "../integrations/pakka/resources.js";
import type { PakkaConnection } from "../integrations/pakka/connection.js";
import {
  registerNotificationWorker,
  notificationWorkerCommand,
} from "../integrations/pakka/notification-browser.js";
import { attachPakkaExtensions, type PakkaExtensions } from "../integrations/pakka/extensions.js";
import { FleetProvider, useFleet } from "../features/fleet/FleetContext.js";
import { Application } from "./Application.js";
import "./style.css";
import "../features/conversations/collaboration.css";
import "../features/conversations/conversation-panels.css";
import "../features/conversations/conversation-usage.css";
import "../features/conversations/conversation.css";
import "../features/conversations/floating-composer.css";
import "../features/conversations/workspace-directory.css";
import "../features/conversations/notebook/notebook.css";
import "../features/fleet/fleet-experience.css";
import "../features/settings/appearance.css";
import "../features/settings/model-connections.css";
import "../features/settings/model-redesign.css";
import "../features/settings/model-reference.css";
import "../features/settings/notification-settings.css";
import "../features/settings/plugins.css";
import "../features/settings/provider-directory.css";
import "../integrations/pakka/plugin-entries.css";
import "../ui/directory-field.css";

const loadWorkspaceView = () =>
  import("../features/conversations/WorkspaceView.js").then((m) => ({
    default: m.WorkspaceView,
  }));
const loadConversationView = () =>
  import("../features/conversations/ConversationView.js").then((m) => ({
    default: m.ConversationView,
  }));
const WorkspaceView = lazy(loadWorkspaceView);
const ConversationView = lazy(loadConversationView);
const ConversationExtensions = lazy(() =>
  import("../integrations/pakka/ConversationExtensions.js").then((m) => ({
    default: m.ConversationExtensions,
  })),
);
const PeopleView = lazy(() =>
  import("../features/identity/PeopleView.js").then((m) => ({
    default: m.PeopleView,
  })),
);

function WorkspaceRoute(props: UiViewProps<string>) {
  const wire = useContext(BuiltinWorkspace)?.connection;
  return wire && workspaceOwner(wire) === props.bindings ? (
    <WorkspaceView {...props} bindings={wire} />
  ) : null;
}
function PeopleRoute(props: UiViewProps<PakkaConnection>) {
  return <PeopleView {...props} />;
}

function conversationPlugin(registry: UiRegistry) {
  function History(props: UiViewProps<string>) {
    const workspace = useContext(BuiltinWorkspace);
    const wire = workspace?.connection;
    const extensions = workspace?.extensions;
    const title = useCallback(
      (name: string) => {
        if (!props.ui.signal.aborted) registry.setTitle(props.ui.instanceId, name);
      },
      [props.ui],
    );
    if (!wire || workspaceOwner(wire) !== props.bindings) return null;
    return (
      <ConversationView
        {...props}
        bindings={wire}
        onTitle={title}
        contributions={
          !extensions
            ? undefined
            : (target, menuTarget) => (
                <ConversationExtensions
                  menuTarget={menuTarget}
                  ui={props.ui}
                  target={target}
                  extensions={extensions}
                  preferenceKey={JSON.stringify([
                    "pakka.plugin-menu",
                    wire.serverId,
                    wire.person.id,
                  ])}
                />
              )
        }
      />
    );
  }
  return defineUiPlugin<string>({
    api: 1,
    runtime: "react19-astryx0.7.15",
    id: "conversations",
    version: "0.1.0",
    title: "Session 与对话",
    views: [
      {
        id: "workspace",
        title: "Session 与对话",
        placement: "page",
        navigation: true,
        render: WorkspaceRoute,
      },
      {
        id: "history",
        title: "对话",
        placement: "page",
        resourceTypes: [{ source: "pakka", type: "conversation" }],
        render: History,
      },
    ],
  });
}
const peopleSettings = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "people-settings",
  version: "0.1.0",
  title: "设备与访问",
  views: [
    {
      id: "people",
      title: "设备与访问",
      placement: "settings",
      navigation: true,
      render: PeopleRoute,
    },
  ],
});
const initialCredential = takeLoginCredential();
function Root() {
  const fleet = useFleet();
  const useCookie =
    fleet.hostKind === "browser" && !fleet.nodes.length && /^https?:$/.test(location.protocol);
  const cookie = usePakkaConnection(useCookie);
  const identity = useCookie
    ? cookie
    : {
        connection: fleet.activeConnection,
        busy: fleet.connecting,
        retaining: false,
        error: fleet.connectionError,
        login: async () => {
          if (!fleet.activeNodeId) return false;
          return fleet.selectNode(fleet.activeNodeId);
        },
        logout: async () => {
          if (fleet.activeNodeId) await fleet.logoutNode(fleet.activeNodeId);
        },
      };
  const { connection: workspace, owner } = useWorkspaceBinding(
    identity.connection,
    useCookie,
    cookie.retaining,
    fleet.nodes.find((n) => n.nodeId === fleet.activeNodeId),
  );
  const [published, setPublished] = useState<{ source: PakkaConnection; api: PakkaExtensions }>();
  const current = useRef<PakkaConnection | null>(null);
  const extensions = useRef<ReturnType<typeof attachPakkaExtensions> | null>(null);
  current.current = identity.connection;
  const notificationPerson = useRef<string | null | undefined>(undefined);
  const [registry] = useState(() => {
    const host = createUiRegistry({
      title: (target, fallback) => {
        if (target.resource?.source === "pakka" && target.resource.type === "session")
          return `${fallback} · ${target.resource.id.slice(0, 8)}`;
        if (target.resource?.source !== "pakka" || target.resource.type !== "conversation")
          return fallback;
        const ref = conversationReference(target.resource);
        return `${fallback} ${ref.conversationId} · ${ref.sessionId.slice(0, 8)}`;
      },
      resolve: async (resource, signal) => {
        if (resource.source !== "pakka" || resource.type !== "conversation")
          return { status: "unsupported", reference: resource };
        const connection = current.current;
        if (!connection)
          return {
            status: "unavailable",
            reference: resource,
            message: "请先连接 Pakka。",
          };
        const combined = AbortSignal.any([signal, connection.signal]);
        const { resolution } = await connection.services.request(
          {
            op: "resource.resolve",
            reference: conversationReference(resource),
          },
          { signal: combined },
        );
        combined.throwIfAborted();
        if (current.current !== connection) throw new Error("连接身份已变化。");
        const view = { plugin: "conversations", view: "history", resource };
        if (resolution.status === "loaded") return { status: "ready", reference: resource, view };
        if (resolution.status === "unloaded")
          return { status: "unloaded", reference: resource, view };
        const messages = {
          forbidden: "当前身份无权读取此原资源。",
          "identity-mismatch": "已登记来源与原 Session 身份不符。",
          unavailable: "原来源当前不可得或不支持只读历史。",
        };
        return {
          status: resolution.status,
          reference: resource,
          message: messages[resolution.status],
        };
      },
    });
    host.publish({
      plugin: appearanceSettings,
      generation: "bundled-0.1.0",
      bindings: undefined,
    });
    return host;
  });
  useLayoutEffect(() => () => registry.clearNotices(), [identity.connection, registry]);
  useEffect(() => {
    if (fleet.hostKind === "tauri" || !isSecureContext || !("serviceWorker" in navigator)) return;
    let active = true;
    let notice: string | undefined;
    void registerNotificationWorker().catch(() => {
      if (active)
        notice = registry.notice({
          tone: "warning",
          message: "通知 worker 未能加载，请在通知设置中核对；这不影响模型工作。",
        });
    });
    return () => {
      active = false;
      if (notice) registry.dismiss(notice);
    };
  }, [fleet.hostKind, registry]);
  useEffect(() => {
    const personId = identity.connection?.person.id ?? null;
    const previous = notificationPerson.current;
    if (previous === personId) return;
    notificationPerson.current = personId;
    if (previous === undefined && personId === null) return;
    if (fleet.hostKind === "tauri" || !isSecureContext || !("serviceWorker" in navigator)) return;
    let active = true;
    let notice: string | undefined;
    void notificationWorkerCommand("clear").catch(() => {
      if (active)
        notice = registry.notice({
          tone: "warning",
          message: "已显示的系统通知清理未得到确认，请检查浏览器通知区。",
        });
    });
    return () => {
      active = false;
      if (notice) registry.dismiss(notice);
    };
  }, [fleet.hostKind, identity.connection?.person.id, registry]);
  // The bundled routes retain only the owner key. Remote contributions
  // remain connection-scoped and never survive a binding change.
  useLayoutEffect(() => {
    if (!owner) return;
    registry.publish({ plugin: conversationPlugin(registry), generation: owner, bindings: owner });
    return () => {
      try {
        registry.remove("conversations");
      } catch {
        /* Reported by registry. */
      }
    };
  }, [owner, registry]);
  useLayoutEffect(() => {
    const connection = identity.connection;
    if (!connection) return;
    const attached = attachPakkaExtensions(connection, registry);
    setPublished({ source: connection, api: attached });
    const plugins = [
      modelSettings(connection),
      hostVersionSettings,
      ...(connection.serviceFeatures.includes("conversation-profile")
        ? [conversationProfiles]
        : []),
      ...(connection.person.role === "admin" && connection.person.resources === "*"
        ? [presetSettings]
        : []),
      notificationSettings,
      ...(connection.person.role === "admin" ? [sessionSettings] : []),
      ...(connection.person.role === "admin" && connection.person.resources === "*"
        ? [peopleSettings]
        : []),
    ];
    for (const plugin of plugins)
      registry.publish({
        plugin,
        generation: connection.identity,
        bindings: connection,
      });
    extensions.current = attached;
    const manageExtensions =
      connection.person.role === "admin" && connection.person.resources === "*";
    if (manageExtensions)
      registry.publish({
        plugin: extensionSettings,
        generation: connection.identity,
        bindings: {
          connection,
          synchronize: attached.refresh,
          registry,
          extensions: attached,
        },
      });
    void attached.refresh().catch(() => {
      if (!connection.signal.aborted && !connection.isStopping?.())
        registry.notice({
          tone: "warning",
          message: "插件发现未能完成，可手动刷新。",
        });
    });
    return () => {
      if (extensions.current === attached) extensions.current = null;
      setPublished((previous) => (previous?.api === attached ? undefined : previous));
      try {
        attached.dispose();
      } catch {
        /* Registry retains and reports cleanup failures. */
      }
      if (manageExtensions) {
        try {
          registry.remove(extensionSettings.id);
        } catch {
          /* Registry retains and reports the cleanup failure. */
        }
      }
      for (const plugin of plugins) {
        try {
          registry.remove(plugin.id);
        } catch {
          /* Registry retains and reports the cleanup failure. */
        }
      }
    };
  }, [identity.connection, registry]);
  useEffect(() => {
    if (!identity.error) return;
    const id = registry.notice({ tone: "warning", message: identity.error });
    return () => registry.dismiss(id);
  }, [identity.error, registry]);
  useEffect(
    () => () => {
      try {
        registry.dispose();
      } catch {
        /* App shutdown; retained cleanup result remains unconfirmed. */
      }
    },
    [registry],
  );
  const prepareView = useCallback(
    async (target: ViewTarget) => {
      await extensions.current?.prepare(target);
    },
    [identity.connection],
  );
  return (
    <BuiltinWorkspace.Provider
      value={{
        connection: workspace,
        reconnect: workspace?.detached
          ? () => {
              if (!identity.busy) void identity.login();
            }
          : undefined,
        extensions: published?.source === workspace ? published?.api : undefined,
      }}
    >
      <Application
        registry={registry}
        prepareView={prepareView}
        identity={identity}
        initialCredential={initialCredential}
        refreshExtensions={async () => {
          const attached = extensions.current;
          try {
            await attached?.refresh();
          } catch {
            if (
              !attached ||
              extensions.current !== attached ||
              identity.connection?.signal.aborted ||
              identity.connection?.isStopping?.()
            )
              return;
            registry.notice({
              tone: "warning",
              message: "插件发现未能完成，请检查连接后重试。",
            });
          }
        }}
      />
    </BuiltinWorkspace.Provider>
  );
}

const element = document.getElementById("app");
if (!element) throw new Error("Application entry is missing");
createRoot(element).render(
  <FleetProvider>
    <Root />
  </FleetProvider>,
);
