import { createElement, lazy, type ComponentType } from "react";
import { defineUiPlugin, type UiViewProps } from "@pakka/webui-sdk";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { ExtensionSettingsBindings } from "./ExtensionSettingsView.js";

function lazyView<T>(loader: () => Promise<{ default: ComponentType<UiViewProps<T>> }>) {
  const Component = lazy(loader);
  return function LazySettingsView(props: UiViewProps<T>) {
    return createElement(Component, props);
  };
}

const AppearanceView = lazyView<unknown>(() =>
  import("./AppearanceView.js").then((m) => ({ default: m.AppearanceView })),
);
const ModelConnectionsView = lazyView<PakkaConnection>(() =>
  import("./ModelConnectionsView.js").then((m) => ({ default: m.ModelConnectionsView })),
);
const ModelDefaultsView = lazyView<PakkaConnection>(() =>
  import("./ModelDefaultsView.js").then((m) => ({ default: m.ModelDefaultsView })),
);
const SessionBudgetView = lazyView<PakkaConnection>(() =>
  import("./SessionBudgetView.js").then((m) => ({ default: m.SessionBudgetView })),
);
const NotificationSettingsView = lazyView<PakkaConnection>(() =>
  import("./NotificationSettingsView.js").then((m) => ({ default: m.NotificationSettingsView })),
);
const ExtensionSettingsView = lazyView<ExtensionSettingsBindings>(() =>
  import("./ExtensionSettingsView.js").then((m) => ({ default: m.ExtensionSettingsView })),
);

export const appearanceSettings = defineUiPlugin({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "appearance-settings",
  version: "0.1.0",
  title: "外观",
  views: [
    {
      id: "appearance",
      title: "外观",
      placement: "settings",
      navigation: true,
      render: AppearanceView,
    },
  ],
});
const AgentPresetsView = lazyView<PakkaConnection>(() =>
  import("../profiles/AgentPresetsView.js").then((m) => ({ default: m.AgentPresetsView })),
);
const ConversationProfileView = lazyView<PakkaConnection>(() =>
  import("../profiles/ConversationProfileView.js").then((m) => ({
    default: m.ConversationProfileView,
  })),
);

const HostVersionView = lazyView<PakkaConnection>(() =>
  import("./HostVersionView.js").then((m) => ({ default: m.HostVersionView })),
);
export const hostVersionSettings = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "host-version",
  version: "0.1.0",
  title: "Pakka 版本与运行",
  views: [
    {
      id: "manage",
      title: "Pakka 版本与运行",
      placement: "settings",
      navigation: true,
      render: HostVersionView,
    },
  ],
});

export const presetSettings = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "agent-presets",
  version: "0.1.0",
  title: "Agent Presets",
  views: [
    {
      id: "catalog",
      title: "Agent Presets",
      placement: "settings",
      navigation: true,
      render: AgentPresetsView,
    },
  ],
});

export const conversationProfiles = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "conversation-profile",
  version: "0.1.0",
  title: "Conversation Profile",
  views: [
    {
      id: "edit",
      title: "Conversation Profile",
      placement: "page",
      resourceTypes: [{ source: "pakka", type: "conversation" }],
      render: ConversationProfileView,
    },
  ],
});

export const extensionSettings = defineUiPlugin<ExtensionSettingsBindings>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "extension-settings",
  version: "0.1.0",
  title: "插件",
  views: [
    {
      id: "facets",
      title: "插件",
      placement: "settings",
      navigation: true,
      render: ExtensionSettingsView,
    },
  ],
});

export const notificationSettings = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "notification-settings",
  version: "0.1.0",
  title: "通知",
  views: [
    {
      id: "notifications",
      title: "通知",
      placement: "settings",
      navigation: true,
      resourceTypes: [{ source: "pakka", type: "conversation" }],
      render: NotificationSettingsView,
    },
  ],
});

export const sessionSettings = defineUiPlugin<PakkaConnection>({
  api: 1,
  runtime: "react19-astryx0.7.15",
  id: "session-settings",
  version: "0.1.0",
  title: "Session 设置",
  views: [
    {
      id: "budget",
      title: "Session 预算",
      placement: "settings",
      navigation: true,
      resourceTypes: [{ source: "pakka", type: "session" }],
      render: SessionBudgetView,
    },
  ],
});

export function modelSettings(connection: PakkaConnection) {
  return defineUiPlugin<PakkaConnection>({
    api: 1,
    runtime: "react19-astryx0.7.15",
    id: "model-settings",
    version: "0.1.0",
    title: "模型设置",
    views: [
      {
        id: "defaults",
        title: "新对话默认模型",
        placement: "settings",
        navigation: true,
        render: ModelDefaultsView,
      },
      ...(connection.person.role === "admin"
        ? [
            {
              id: "connections",
              title: "提供商与模型",
              placement: "settings" as const,
              navigation: true,
              render: ModelConnectionsView,
            },
          ]
        : []),
    ],
  });
}
