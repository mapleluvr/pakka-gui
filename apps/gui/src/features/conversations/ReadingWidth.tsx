import { useEffect, useState, type CSSProperties } from "react";
import { useToolbarPopover } from "./useToolbarPopover.js";
import { ComposerIcon } from "./ComposerIcons.js";

const key = "pakka.layout.desktop.reading-width";
const eventName = "pakka-reading-width-changed";
type Width = { mode: "fixed" | "full"; pixels: number };
const initial: Width = { mode: "fixed", pixels: 820 };
const labels = {
  initial: "使用默认桌面宽度",
  saved: "桌面偏好已保存到此客户端",
  temporary: "未能保存，仅在当前页面生效",
  unreadable: "无法读取此客户端的桌面偏好",
};
type Preference = { value: Width; status: keyof typeof labels };
function read(): Preference | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return { value: initial, status: "initial" };
    const value = JSON.parse(raw);
    if (
      value &&
      (value.mode === "fixed" || value.mode === "full") &&
      Number.isInteger(value.pixels) &&
      value.pixels >= 560 &&
      value.pixels <= 1440 &&
      value.pixels % 20 === 0
    )
      return { value: { mode: value.mode, pixels: value.pixels }, status: "saved" };
  } catch {
    // Keep the page's current width when a refresh cannot read the preference.
  }
  return undefined;
}
export function useReadingWidth() {
  const [{ value, status }, setPreference] = useState<Preference>(
    () => read() ?? { value: initial, status: "unreadable" },
  );
  useEffect(() => {
    const sync = () => {
      const current = read();
      setPreference(
        (prev) =>
          current ??
          (prev.status === "temporary" ? prev : { value: prev.value, status: "unreadable" }),
      );
    };
    const external = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      sync();
    };
    window.addEventListener("storage", external);
    window.addEventListener(eventName, sync);
    return () => {
      window.removeEventListener("storage", external);
      window.removeEventListener(eventName, sync);
    };
  }, []);
  function change(next: Width) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setPreference({ value: next, status: "temporary" });
      return;
    }
    setPreference({ value: next, status: "saved" });
    window.dispatchEvent(new Event(eventName));
  }
  return {
    value,
    status,
    change,
    style: {
      "--conversation-reading-width": value.mode === "full" ? "none" : `${value.pixels}px`,
    } as CSSProperties,
  };
}
export function ReadingWidth({ preference }: { preference: ReturnType<typeof useReadingWidth> }) {
  const { value, status, change } = preference;
  const node = useToolbarPopover();
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 760px)");
    const resize = () => setMobile(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  return (
    <details className="reading-width" ref={node}>
      <summary className="reader-action" aria-label="阅读宽度" title="阅读宽度">
        <ComposerIcon name="width" />
      </summary>
      <div className="reading-width-panel">
        <header>
          <h2>阅读宽度</h2>
          <output>{value.mode === "full" ? "全宽" : `${value.pixels} px`}</output>
        </header>
        <p>
          {mobile
            ? "当前按屏幕宽度排版。请在较宽窗口调整此客户端的桌面偏好。"
            : "调整桌面窗口的消息正文宽度。"}
        </p>
        <fieldset disabled={mobile}>
          <legend className="visually-hidden">桌面阅读宽度</legend>
          <div className="reading-width-presets">
            {([640, 820, 1040, "full"] as const).map((preset, index) => (
              <button
                key={preset}
                type="button"
                aria-pressed={
                  preset === "full"
                    ? value.mode === "full"
                    : value.mode === "fixed" && value.pixels === preset
                }
                onClick={() =>
                  change(
                    preset === "full"
                      ? { ...value, mode: "full" }
                      : { mode: "fixed", pixels: preset },
                  )
                }
              >
                <span className="reading-width-glyph" data-width={preset} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {["窄", "适中", "宽", "全宽"][index]}
              </button>
            ))}
          </div>
          {!mobile && (
            <>
              <input
                aria-label="自定义阅读宽度"
                type="range"
                min="560"
                max="1440"
                step="20"
                disabled={value.mode === "full"}
                value={value.pixels}
                onChange={(event) => change({ mode: "fixed", pixels: Number(event.target.value) })}
              />
              <div className="reading-width-limits">
                <span>560 px</span>
                <span>1440 px</span>
              </div>
            </>
          )}
        </fieldset>
        {!mobile && (
          <p>
            {value.mode === "full"
              ? "正文按可用宽度排版，保留两侧留白。"
              : "窗口较窄时自动适应，放大后恢复设定宽度。"}
          </p>
        )}
        <footer>
          <span role="status">{labels[status]}</span>
          {!mobile && (
            <button className="reader-action" type="button" onClick={() => change(initial)}>
              恢复默认
            </button>
          )}
        </footer>
      </div>
    </details>
  );
}
