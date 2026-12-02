import { useState, useEffect } from "react";
import type { Zone } from "./catalog.js";
export function useCloseHandles(
  zone: Zone,
  activePanel: boolean,
  overlay: boolean,
) {
  const [alt, setAlt] = useState(false),
    [manual, manage] = useState(false);
  useEffect(() => {
    setAlt(false);
    manage(false);
  }, [zone, activePanel]);
  useEffect(() => {
    if (!activePanel || zone !== "opened" || overlay) return;
    function keyDown(e: KeyboardEvent) {
      if (
        e.isComposing ||
        (e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,select,[contenteditable=true]"))
      )
        return;
      if (e.key === "Alt" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        setAlt(true);
      }
      if (e.key === "Escape" && manual) {
        e.preventDefault();
        manage(false);
        setAlt(false);
      }
    }
    const off = () => setAlt(false),
      up = (e: KeyboardEvent) => {
        if (!e.altKey || e.key === "Alt") off();
      };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", off);
    document.addEventListener("visibilitychange", off);
    return () => {
      off();
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", off);
      document.removeEventListener("visibilitychange", off);
    };
  }, [activePanel, zone, manual, overlay]);

  return { hold: zone === "opened" && (manual || alt), manual, manage };
}
