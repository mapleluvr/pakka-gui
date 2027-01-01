import type { UiAnswerFigure } from "@pakka/gui-sdk";
import type { PakkaConnection } from "../../../integrations/pakka/connection.js";
import type { ModFigure } from "./declarations.js";

function catalogue() {
  const figures = new Set<{ key: string; draw: UiAnswerFigure["draw"] }>();
  const listeners = new Set<() => void>();
  let revision = 0;
  function update() {
    revision++;
    listeners.forEach((notify) => notify());
  }
  return {
    register(extension: string, exports: unknown, signal: AbortSignal) {
      if (signal.aborted || !Array.isArray(exports) || !exports.length || exports.length > 16)
        return;
      const entries: { key: string; draw: UiAnswerFigure["draw"] }[] = [];
      for (const candidate of exports) {
        if (
          !candidate ||
          typeof candidate.id !== "string" ||
          !/^[a-z][a-z0-9-]{0,31}$/.test(candidate.id) ||
          !Number.isSafeInteger(candidate.version) ||
          candidate.version < 1 ||
          candidate.version > 65535 ||
          typeof candidate.draw !== "function"
        )
          return;
        entries.push({
          key: extension + "/" + candidate.id + "@" + candidate.version,
          draw: candidate.draw as UiAnswerFigure["draw"],
        });
      }
      for (const item of entries) figures.add(item);
      signal.addEventListener(
        "abort",
        () => {
          for (const item of entries) figures.delete(item);
          update();
        },
        { once: true },
      );
      update();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    snapshot: () => revision,
    resolve(spec: ModFigure) {
      const matches = Array.from(figures).filter((f) => f.key === spec.name + "@" + spec.version);
      if (matches.length !== 1) return null;
      try {
        const draw = matches[0]!.draw;
        const result = draw(Object.freeze({ ...spec.props }));
        if (!result) return null;
        const { title, svg } = result;
        return typeof title === "string" &&
          title.trim() &&
          title.length <= 128 &&
          typeof svg === "string"
          ? { title, svg }
          : null;
      } catch {
        return null;
      }
    },
  };
}
const catalogues = new WeakMap<object, ReturnType<typeof catalogue>>();
export function presentations(connection: PakkaConnection) {
  const key = connection.catalogueKey ?? connection;
  let result = catalogues.get(key);
  if (!result) catalogues.set(key, (result = catalogue()));
  return result;
}
