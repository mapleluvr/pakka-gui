/** Observer on a Conversation service binding. No grant or reusable proof crosses this port. */
export interface UiActionCheck {
  readonly action: string;
  readonly version: number;
  readonly allowed: boolean;
  readonly selected: number | null;
  readonly requires?: { readonly key: string; readonly versions: readonly number[] };
  readonly reason: "ready" | "protocol" | "unavailable" | "read" | "write" | "pending";
}

export interface UiAdmissionSnapshot {
  readonly phase: "checking" | "checked" | "legacy" | "unknown" | "forbidden";
  /** Current, applicable actions for this extension and exact target. Empty otherwise. */
  readonly actions: readonly UiActionCheck[];
}

export interface UiAdmission {
  getSnapshot(): UiAdmissionSnapshot;
  subscribe(listener: () => void): () => void;
  /** Recheck only. Never submit work or replay a previous call. */
  refresh(): Promise<void>;
}

/** Combine with the caller's service binding. Absent for app views and older hosts. */
export interface UiAdmissionBinding {
  readonly admission?: UiAdmission;
}
