import type {
  UiContext,
  UiHandoffBinding,
  UiMaterial,
  UiSelection,
  UiSelectionAction,
  UiSelectionSnapshot,
} from "@pakka/gui-sdk";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { viewHref } from "../../host/links.js";
import { conversationResource } from "../../integrations/pakka/resources.js";
import { targetKey } from "./journal.js";
import type { Destination, Version } from "./exchange.js";

interface Publication {
  extension: string;
  generation: string;
  plugin: string;
  view: string;
  title: string;
  signal: AbortSignal;
}
interface Action {
  owner: Publication;
  id: string;
  spec: UiSelectionAction;
}
export interface Editor extends Destination {
  ui: UiContext;
  title: string;
}
interface Pick {
  editor: Editor;
  version: Version;
  source: Publication;
}
export interface Review {
  owner: Publication;
  choice: { extension: string; generation: string; selection: UiMaterial; current(): boolean };
  picked?: Pick;
  action?: Action;
  signal: AbortSignal;
}
function assertOpen(ok: unknown): asserts ok {
  if (!ok) throw Error("当前选择或界面已失效，请重新选择。");
}
function validate(value: UiMaterial) {
  const id = /^[a-z0-9.:_-]{1,128}$/i;
  assertOpen(
    typeof value.resource === "string" &&
      id.test(value.resource) &&
      typeof value.revision === "string" &&
      id.test(value.revision) &&
      typeof value.note === "string" &&
      value.note.trim() &&
      value.note.length <= 512 &&
      value.bytes instanceof Uint8Array &&
      value.bytes.length &&
      value.bytes.length <= 192 * 1024,
  );
  const bytes = new Uint8Array(value.bytes);
  const { resource, revision, note } = value;
  if (value.mediaType === "text/plain") {
    assertOpen(!value.region && new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim());
    return { resource, revision, note, mediaType: value.mediaType, bytes };
  }
  assertOpen(value.mediaType === "image/png" && value.region && bytes.length >= 33);
  const { x, y, width, height } = value.region;
  const header = new DataView(bytes.buffer);
  assertOpen(
    [x, y, width, height].every((n) => Number.isSafeInteger(n) && n >= 0) &&
      width &&
      height &&
      header.getUint32(0) === 0x89504e47 &&
      header.getUint32(4) === 0x0d0a1a0a &&
      header.getUint32(12) === 0x49484452 &&
      header.getUint32(16) === width &&
      header.getUint32(20) === height,
  );
  return {
    resource,
    revision,
    note,
    mediaType: value.mediaType,
    bytes,
    region: { x, y, width, height },
  };
}

function parseActions(owner: Publication, value: unknown): Action[] {
  if (!Array.isArray(value) || value.length > 32) return [];
  const actions: Action[] = [];
  for (const action of value) {
    if (
      action?.version !== 1 ||
      action.accepts !== "image/png" ||
      action.result !== "swatches" ||
      typeof action.run !== "function" ||
      typeof action.id !== "string" ||
      !/^[a-z0-9._-]{1,64}$/i.test(action.id) ||
      typeof action.title !== "string" ||
      !action.title.trim() ||
      action.title.length > 80 ||
      !Number.isSafeInteger(action.order ?? 0)
    )
      continue;
    const id = JSON.stringify([owner.extension, owner.generation, action.id]);
    if (actions.some((a) => a.id === id)) return [];
    actions.push({ owner, id, spec: Object.freeze({ ...action }) });
  }
  return actions;
}

function createRegistry(connection: PakkaConnection) {
  const sources = new Set<Publication>(),
    actions = new Set<Action>(),
    editors = new Set<Editor>();
  let pick: Pick | undefined;
  let review: Review | undefined;
  let reviewLife: AbortController | undefined;
  let receiver: Editor | undefined;
  const listeners = new Set<() => void>();
  const selected = new Set<() => void>();
  const project = () => ({ sources: [...sources], editors: [...editors], review, pick });
  let snapshot = project();
  function changed() {
    snapshot = project();
    for (const fn of [...selected, ...listeners]) {
      try {
        fn();
      } catch {
        /* One extension cannot block sibling updates. */
      }
    }
  }
  function cancel() {
    const end = reviewLife;
    review = undefined;
    reviewLife = undefined;
    receiver = undefined;
    end?.abort();
    changed();
  }
  function clearPick() {
    pick = undefined;
    if (review?.picked) cancel();
    else changed();
  }
  function focused(ui: UiContext, source: Publication) {
    const current = ui.getLocation();
    return (
      current?.plugin === source.plugin &&
      current.view === source.view &&
      current.instanceId === ui.instanceId
    );
  }
  function bind(owner: Publication): UiHandoffBinding {
    return Object.freeze({
      selection(ui: UiContext, lifetime: AbortSignal): UiSelection {
        assertOpen(ui.pluginId === owner.plugin && ui.generation === owner.generation);
        const signal = AbortSignal.any([ui.signal, lifetime, owner.signal, connection.signal]);
        signal.throwIfAborted();
        let selection: UiMaterial | undefined;
        const listeners = new Set<() => void>();
        const available = () =>
          selection?.mediaType === "image/png"
            ? [...actions].sort(
                (a, b) => (a.spec.order ?? 0) - (b.spec.order ?? 0) || a.id.localeCompare(b.id),
              )
            : [];
        function project(): UiSelectionSnapshot {
          return Object.freeze({
            ready: !!selection && !signal.aborted,
            picking: pick?.source === owner,
            actions: Object.freeze(
              available().map((a) => Object.freeze({ id: a.id, title: a.spec.title })),
            ),
          });
        }
        let state = project();
        function emit() {
          const next = project();
          if (JSON.stringify(state) === JSON.stringify(next)) return;
          state = next;
          for (const f of listeners) f();
        }
        selected.add(emit);
        const off = ui.subscribeLocation(() => {
          if (focused(ui, owner)) return;
          if (pick?.source === owner) clearPick();
          if (review?.owner === owner) cancel();
        });
        signal.addEventListener(
          "abort",
          () => {
            selected.delete(emit);
            off();
            listeners.clear();
            if (review && review.choice.selection === selection) cancel();
            selection = undefined;
            state = project();
          },
          { once: true },
        );
        return Object.freeze({
          subscribe(fn: () => void) {
            if (!signal.aborted) listeners.add(fn);
            return () => {
              listeners.delete(fn);
            };
          },
          getSnapshot: () => state,
          replace(value: UiMaterial | null) {
            signal.throwIfAborted();
            if (review?.choice.selection === selection && review) cancel();
            selection = undefined;
            try {
              if (value) selection = validate(value);
            } finally {
              emit();
            }
          },
          open(actionId?: string) {
            const material = selection;
            if (!material || signal.aborted || !focused(ui, owner) || review) return;
            const action =
              actionId === undefined ? undefined : available().find((a) => a.id === actionId);
            if (actionId !== undefined && !action) return;
            reviewLife = new AbortController();
            const active = AbortSignal.any([
              signal,
              reviewLife.signal,
              ...(action ? [action.owner.signal] : []),
            ]);
            const picked = !action && pick?.source === owner ? pick : undefined;
            const current = () =>
              !active.aborted &&
              focused(ui, owner) &&
              material === selection &&
              (!action || actions.has(action)) &&
              (!picked || pick === picked);
            review = {
              owner,
              signal: active,
              picked,
              action,
              choice: {
                current,
                selection: material,
                extension: owner.extension,
                generation: owner.generation,
              },
            };
            changed();
          },
        });
      },
    });
  }
  function origin(source: { extension: string; generation: string }) {
    return [...sources].find(
      (o) => o.extension === source.extension && o.generation === source.generation,
    )?.signal;
  }
  const host: Destination["host"] = {
    origin,
    actor: connection.person.id,
    server: connection.serverId,
    client: connection.serviceFeatures?.includes("materialApi:1")
      ? connection.extensions.materials
      : undefined,
    async verify(target, signal) {
      signal.throwIfAborted();
      assertOpen(!connection.isStopping?.());
      await connection.workbench.request({ op: "hello" }, { signal });
      const { resolution } = await connection.services.request(
        {
          op: "resource.resolve",
          reference: {
            kind: "conversation",
            sessionId: target.sessionId,
            conversationId: target.conversationId,
          },
        },
        { signal },
      );
      signal.throwIfAborted();
      assertOpen(
        resolution.status === "loaded" && targetKey(resolution.target) === targetKey(target),
      );
    },
  };
  return {
    host,
    origin,
    choose(input: Review, editor: Editor) {
      assertOpen(
        input === review &&
          input.choice.current() &&
          !input.action &&
          editors.has(editor) &&
          !editor.signal.aborted,
      );
      assertOpen(!input.picked || input.picked.editor === editor);
      receiver = editor;
      return editor;
    },
    getSnapshot: () => snapshot,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    register(owner: Publication, module: Record<string, unknown>): UiHandoffBinding | undefined {
      if (owner.signal.aborted) return;
      const spec = module.materialSource as { version?: number; view?: string } | undefined;
      const source = spec?.version === 1 && spec.view === owner.view && !!owner.view;
      const added = parseActions(owner, module.selectionActions);
      if (!source && !added.length) return;
      if (source) sources.add(owner);
      for (const a of added) actions.add(a);
      owner.signal.addEventListener(
        "abort",
        () => {
          sources.delete(owner);
          for (const a of added) actions.delete(a);
          if (pick?.source === owner) clearPick();
          if (review?.owner === owner || review?.action?.owner === owner) cancel();
          changed();
        },
        { once: true },
      );
      changed();
      if (source) return bind(owner);
    },
    addEditor(editor: Editor) {
      editors.add(editor);
      changed();
      const off = editor.ui.subscribeLocation(() => {
        if (!pick || pick.editor !== editor) return;
        const active = editor.ui.getLocation();
        if (active?.plugin !== pick.source.plugin || active.view !== pick.source.view) clearPick();
      });
      editor.signal.addEventListener(
        "abort",
        () => {
          off();
          editors.delete(editor);
          if (pick?.editor === editor) clearPick();
          if (receiver === editor) cancel();
          changed();
        },
        { once: true },
      );
    },
    async pick(editor: Editor, source: Publication) {
      const version = await editor.journal.capture();
      assertOpen(
        editors.has(editor) &&
          sources.has(source) &&
          editor.ui.instanceId === editor.ui.getLocation()?.instanceId,
      );
      pick = { editor, source, version };
      changed();
      location.hash = viewHref({ plugin: source.plugin, view: source.view });
    },
    back(editor: Editor) {
      cancel();
      clearPick();
      if (editors.has(editor))
        location.hash = viewHref({
          plugin: "conversations",
          view: "history",
          resource: conversationResource(editor.target),
        });
    },
    cancel,
    clearPick,
    async inspect(input: Review) {
      const { choice, owner, action, signal } = input;
      const { selection } = choice;
      assertOpen(action && selection.mediaType === "image/png");
      const verify = async () => {
        assertOpen(choice.current() && review === input);
        await connection.workbench.request({ op: "hello" }, { signal });
        const rows = await connection.extensions.list(undefined, { signal });
        assertOpen(
          choice.current() &&
            [owner, action.owner].every((pub) =>
              rows.some(
                (row) =>
                  row.manifest.id === pub.extension &&
                  row.facet === "webui" &&
                  row.phase === "ready" &&
                  row.generation === pub.generation,
              ),
            ),
        );
      };
      await verify();
      const result = await action.spec.run({
        bytes: selection.bytes.slice(),
        region: { ...selection.region },
        signal,
      });
      await verify();
      const colors = result?.swatches;
      assertOpen(
        Array.isArray(colors) &&
          colors.length > 0 &&
          colors.length <= 12 &&
          colors.every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)),
      );
      return [...colors];
    },
  };
}
export type MaterialRegistry = ReturnType<typeof createRegistry>;
const registries = new WeakMap<object, MaterialRegistry>();
export function registryFor(connection: PakkaConnection) {
  const key = connection.catalogueKey ?? connection;
  let instance = registries.get(key);
  if (!instance) {
    instance = createRegistry(connection);
    registries.set(key, instance);
  }
  return instance;
}
