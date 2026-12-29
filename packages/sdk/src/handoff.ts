import type { UiContext } from "./contracts.js";

export interface UiRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A local rendition only. A new selection or note needs a fresh revision, even after undo. */
export type UiMaterial = {
  readonly resource: string;
  readonly revision: string;
  readonly note: string;
  readonly bytes: Uint8Array;
} & (
  | { readonly mediaType: "image/png"; readonly region: UiRegion }
  | { readonly mediaType: "text/plain"; readonly region?: never }
);

export interface UiMaterialSource {
  readonly version: 1;
  /** Registered app page id. */
  readonly view: string;
}

export interface UiSelectionSnapshot {
  readonly ready: boolean;
  readonly picking: boolean;
  readonly actions: readonly { readonly id: string; readonly title: string }[];
}

export interface UiSelection {
  /** Revokes the previous preview; pass null before asynchronous cropping. Never uploads. */
  replace(value: UiMaterial | null): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): UiSelectionSnapshot;
  /** Request a host review, without selecting a recipient or approving an effect. */
  open(actionId?: string): void;
}

export interface UiHandoffBinding {
  selection(ui: UiContext, signal: AbortSignal): UiSelection;
}

export interface UiSelectionAction {
  readonly version: 1;
  readonly id: string;
  readonly title: string;
  readonly order?: number;
  readonly accepts: "image/png";
  readonly result: "swatches";
  run(input: {
    readonly bytes: Uint8Array;
    readonly region: UiRegion;
    readonly signal: AbortSignal;
  }): { swatches: readonly string[] } | Promise<{ swatches: readonly string[] }>;
}

/**
 * Optional author-side controls. Bundle this subpath. The caller owns the container,
 * styling and selection; confirmation and result rendering belong to the host.
 */
export function mountSelectionControls(container: HTMLElement, selection: UiSelection): () => void {
  const doc = container.ownerDocument;
  let events: AbortController | undefined;
  let closed = false;
  function render() {
    if (closed) return;
    events?.abort();
    events = new AbortController();
    const { signal } = events;
    const { ready, picking, actions } = selection.getSnapshot();
    function button(label: string, id?: string) {
      const control = doc.createElement("button");
      control.type = "button";
      control.disabled = !ready;
      control.textContent = label;
      control.addEventListener("click", () => selection.open(id), { signal });
      return control;
    }
    container.replaceChildren(
      button(picking ? "带回原草稿" : "分享到草稿"),
      ...actions.map(({ title, id }) => button(title, id)),
    );
  }
  render();
  const off = selection.subscribe(render);
  return () => {
    if (closed) return;
    closed = true;
    off();
    events?.abort();
    container.replaceChildren();
  };
}
