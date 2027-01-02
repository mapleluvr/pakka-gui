import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createAutoGuiHost } from "@pakka/gui-tauri-bridge";
import { FleetStore } from "./fleet-store.js";
export type { FleetNodeView, TofuAlert } from "./fleet-store.js";
export type { NodeModpackReport, ModpackNodeSnapshot } from "../../integrations/pakka/modpack.js";

const Context = createContext<FleetStore | null>(null);
export function FleetProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => {
    let storage: Storage | undefined;
    try {
      storage = window.localStorage;
    } catch {
      /* Memory-only session. */
    }
    return new FleetStore(createAutoGuiHost(), storage);
  });
  useEffect(() => {
    const drain = () => {
      void store.drain().catch(() => {});
    };
    const syncLocal = (reuseEnv = false) => {
      void store.refreshLocalHost(reuseEnv ? { reuseEnv: true } : undefined).catch(() => {});
    };
    const onFocus = () => {
      drain();
      syncLocal(true);
    };
    drain();
    syncLocal(false);
    window.addEventListener("focus", onFocus);
    const timer = store.hostKind === "tauri" ? window.setInterval(drain, 3000) : undefined;
    const first = store.snapshot().nodes[0];
    if (first) void store.selectNode(first.nodeId);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
      store.dispose();
    };
  }, [store]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
export function useFleet() {
  const store = useContext(Context);
  if (!store) throw Error("FleetProvider 缺失。");
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const {
    retryRoster,
    snapshot: getSnapshot,
    selectionEpoch,
    selectNode,
    parsePairUri,
    confirmPair,
    probeNode,
    probeAll,
    addManualEndpoint,
    logoutNode,
    removeNode,
    approveTofuRotation,
    dismissTofuAlert,
    clearPendingPair,
    ackShareItem,
    markInboxRead,
    dismissInboxItem,
    publishInboxEvent,
    refreshLocalHost,
    configureLocalEnv,
    saveLocalProfile,
    removeLocalProfile,
    startLocalProfile,
    stopLocalProfile,
    readLocalLogs,
    pickLocalDirectory,
    previewLocalUpgrade,
    applyLocalUpgrade,
    completeLocalUpgrade,
    queryLocalUpgrade,
    localUpgradeReference,
  } = store;
  return {
    ...state,
    management: store.management,
    retryRoster,
    logoutNode,
    getSnapshot,
    selectionEpoch,
    selectNode,
    parsePairUri,
    confirmPair,
    probeNode,
    probeAll,
    addManualEndpoint,
    removeNode,
    approveTofuRotation,
    dismissTofuAlert,
    clearPendingPair,
    ackShareItem,
    markInboxRead,
    dismissInboxItem,
    publishInboxEvent,
    refreshLocalHost,
    configureLocalEnv,
    saveLocalProfile,
    removeLocalProfile,
    startLocalProfile,
    stopLocalProfile,
    readLocalLogs,
    pickLocalDirectory,
    previewLocalUpgrade,
    applyLocalUpgrade,
    completeLocalUpgrade,
    queryLocalUpgrade,
    localUpgradeReference,
  };
}
