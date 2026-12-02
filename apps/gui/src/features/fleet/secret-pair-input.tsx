import { useLayoutEffect, useRef } from "react";
import type { PairPreview } from "@pakka/gui-tauri-bridge";

// Pre-capture string, collection, event, and DOM intrinsics at module evaluation time,
// before any shared-realm extension module is materialized or executed.
const stringTrim = Function.prototype.call.bind(String.prototype.trim) as (value: string) => string;
const stringStartsWith = Function.prototype.call.bind(String.prototype.startsWith) as (
  value: string,
  prefix: string,
) => boolean;
const NativeURL = URL;
const urlSearchParamsGetter = Object.getOwnPropertyDescriptor(
  NativeURL.prototype,
  "searchParams",
)?.get;
const urlSearchParams = urlSearchParamsGetter
  ? (Function.prototype.call.bind(urlSearchParamsGetter) as (u: URL) => URLSearchParams)
  : null;
const paramsGet = Function.prototype.call.bind(URLSearchParams.prototype.get) as (
  p: URLSearchParams,
  k: string,
) => string | null;

function isReadyFullPairUri(candidate: string): boolean {
  if (!urlSearchParams || !stringStartsWith(candidate, "pakka://pair?")) return false;
  try {
    const p = urlSearchParams(new NativeURL(candidate));
    const node = paramsGet(p, "node");
    const fp = paramsGet(p, "fp");
    const tok = paramsGet(p, "token");
    const ep = paramsGet(p, "ep");
    return (
      paramsGet(p, "v") === "1" &&
      node !== null &&
      node.length === 27 &&
      fp !== null &&
      fp.length === 79 &&
      tok !== null &&
      tok.length >= 32 &&
      ep !== null &&
      ep.length >= 8
    );
  } catch {
    return false;
  }
}
const weakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add) as <T extends object>(
  set: WeakSet<T>,
  value: T,
) => WeakSet<T>;
const weakSetHas = Function.prototype.call.bind(WeakSet.prototype.has) as <T extends object>(
  set: WeakSet<T>,
  value: T,
) => boolean;
const weakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete) as <T extends object>(
  set: WeakSet<T>,
  value: T,
) => boolean;

const attachShadow =
  typeof Element !== "undefined"
    ? (Function.prototype.call.bind(Element.prototype.attachShadow) as (
        el: Element,
        init: ShadowRootInit,
      ) => ShadowRoot)
    : null;
const setAttribute =
  typeof Element !== "undefined"
    ? (Function.prototype.call.bind(Element.prototype.setAttribute) as (
        el: Element,
        name: string,
        value: string,
      ) => void)
    : null;
const removeAttribute =
  typeof Element !== "undefined"
    ? (Function.prototype.call.bind(Element.prototype.removeAttribute) as (
        el: Element,
        name: string,
      ) => void)
    : null;
const createElement =
  typeof Document !== "undefined"
    ? (Function.prototype.call.bind(Document.prototype.createElement) as (
        doc: Document,
        tagName: string,
      ) => HTMLElement)
    : null;
const appendChild =
  typeof Node !== "undefined"
    ? (Function.prototype.call.bind(Node.prototype.appendChild) as <T extends Node>(
        parent: Node,
        child: T,
      ) => T)
    : null;
const addEventListener =
  typeof EventTarget !== "undefined"
    ? (Function.prototype.call.bind(EventTarget.prototype.addEventListener) as (
        target: EventTarget,
        type: string,
        listener: EventListener,
        options?: boolean | AddEventListenerOptions,
      ) => void)
    : null;
const stopImmediatePropagation =
  typeof Event !== "undefined"
    ? (Function.prototype.call.bind(Event.prototype.stopImmediatePropagation) as (ev: Event) => void)
    : null;
const preventDefault =
  typeof Event !== "undefined"
    ? (Function.prototype.call.bind(Event.prototype.preventDefault) as (ev: Event) => void)
    : null;
const composedPath =
  typeof Event !== "undefined" && typeof Event.prototype.composedPath === "function"
    ? (Function.prototype.call.bind(Event.prototype.composedPath) as (ev: Event) => EventTarget[])
    : null;

const inputValueDesc =
  typeof HTMLInputElement !== "undefined"
    ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
    : undefined;
const getInputValue = inputValueDesc?.get
  ? (Function.prototype.call.bind(inputValueDesc.get) as (el: HTMLInputElement) => string)
  : null;
const setInputValue = inputValueDesc?.set
  ? (Function.prototype.call.bind(inputValueDesc.set) as (el: HTMLInputElement, v: string) => void)
  : null;
const focusElement =
  typeof HTMLElement !== "undefined"
    ? (Function.prototype.call.bind(HTMLElement.prototype.focus) as (el: HTMLElement) => void)
    : null;

const clipboardDataGetter =
  typeof ClipboardEvent !== "undefined"
    ? Object.getOwnPropertyDescriptor(ClipboardEvent.prototype, "clipboardData")?.get
    : undefined;
const getClipboardData = clipboardDataGetter
  ? (Function.prototype.call.bind(clipboardDataGetter) as (
      ev: ClipboardEvent,
    ) => DataTransfer | null)
  : null;
const getTransferData =
  typeof DataTransfer !== "undefined"
    ? (Function.prototype.call.bind(DataTransfer.prototype.getData) as (
        dt: DataTransfer,
        format: string,
      ) => string)
    : null;

interface RegisteredSecretInput {
  onRawText(raw: string): void;
}

const secretInputs = new WeakSet<EventTarget>();
const inputHandlers = new WeakMap<EventTarget, RegisteredSecretInput>();
const weakMapSet = Function.prototype.call.bind(WeakMap.prototype.set) as <
  K extends object,
  V,
>(
  map: WeakMap<K, V>,
  key: K,
  value: V,
) => WeakMap<K, V>;
const weakMapGet = Function.prototype.call.bind(WeakMap.prototype.get) as <
  K extends object,
  V,
>(
  map: WeakMap<K, V>,
  key: K,
) => V | undefined;
const weakMapDelete = Function.prototype.call.bind(WeakMap.prototype.delete) as <
  K extends object,
  V,
>(
  map: WeakMap<K, V>,
  key: K,
) => boolean;

// Install first-responder window capture gatekeeper before any extension code runs,
// preventing shared-realm window/document event listeners from observing keystrokes or pastes.
if (typeof window !== "undefined" && addEventListener && composedPath && stopImmediatePropagation) {
  const guardedEvents = ["paste", "input", "beforeinput", "change", "keydown", "keyup"];
  const gatekeeper: EventListener = (event: Event) => {
    const path = composedPath(event);
    const origin = path.length > 0 ? path[0] : null;
    if (!origin || typeof origin !== "object" || !weakSetHas(secretInputs, origin)) {
      return;
    }
    stopImmediatePropagation(event);
    const handler = weakMapGet(inputHandlers, origin);
    if (!handler) return;

    if (event.type === "paste" && preventDefault && getClipboardData && getTransferData) {
      preventDefault(event);
      const dt = getClipboardData(event as ClipboardEvent);
      if (dt) {
        const pasted = getTransferData(dt, "text/plain");
        if (setInputValue) {
          setInputValue(origin as HTMLInputElement, "");
        }
        handler.onRawText(pasted);
      }
      return;
    }

    if (event.type === "keydown" && getInputValue && setInputValue && preventDefault) {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter") {
        preventDefault(event);
        const current = stringTrim(getInputValue(origin as HTMLInputElement));
        setInputValue(origin as HTMLInputElement, "");
        if (current) {
          handler.onRawText(current);
        }
      }
      return;
    }

    if ((event.type === "input" || event.type === "change") && getInputValue && setInputValue) {
      const current = getInputValue(origin as HTMLInputElement);
      const candidate = stringTrim(current);
      if (isReadyFullPairUri(candidate)) {
        // Scrub the DOM input synchronously before crossing any async boundary.
        setInputValue(origin as HTMLInputElement, "");
        handler.onRawText(candidate);
      }
    }
  };
  for (const type of guardedEvents) {
    addEventListener(window, type, gatekeeper, true);
  }
}

export type ConsumeSecretResult =
  | { readonly matched: false }
  | { readonly matched: true; readonly preview: PairPreview };

/**
 * Hardened pair URI intake: uses pre-captured string intrinsics so shared-realm
 * prototype hooks (e.g. `String.prototype.trim` / `startsWith`) cannot observe the token.
 */
const clipboardObj =
  typeof navigator !== "undefined" && navigator.clipboard ? navigator.clipboard : null;
const clipboardReadText =
  clipboardObj && typeof clipboardObj.readText === "function"
    ? (Function.prototype.call.bind(clipboardObj.readText) as (cb: Clipboard) => Promise<string>)
    : null;

export async function consumeSecretPairInput(
  raw: string,
  parsePairUri: (uri: string) => Promise<PairPreview>,
): Promise<ConsumeSecretResult> {
  const trimmed = stringTrim(raw);
  if (!stringStartsWith(trimmed, "pakka://pair?")) {
    return { matched: false };
  }
  const preview = await parsePairUri(trimmed);
  return { matched: true, preview };
}

export async function consumeClipboardPairInput(
  parsePairUri: (uri: string) => Promise<PairPreview>,
): Promise<ConsumeSecretResult> {
  if (!clipboardObj || !clipboardReadText) {
    throw new Error("当前环境不支持直接读取剪贴板，请在上方安全框粘贴配对链接。");
  }
  const raw = await clipboardReadText(clipboardObj);
  const res = await consumeSecretPairInput(raw, parsePairUri);
  if (!res.matched) {
    throw new Error("剪贴板中未检测到有效的 pakka://pair? 配对链接。");
  }
  return res;
}

const SHADOW_STYLES = `
:host {
  display: block;
}
input {
  box-sizing: border-box;
  width: 100%;
  min-height: 38px;
  padding: 8px 11px;
  border-radius: 9px;
  border: 1px solid var(--app-line, rgba(127, 127, 127, 0.28));
  background: var(--app-background, #141416);
  color: var(--app-text, #f3f3f4);
  font-family: ui-monospace, "Cascadia Code", "SF Mono", Consolas, monospace;
  font-size: 0.82rem;
  outline: none;
}
input:focus {
  border-color: var(--app-text, #f3f3f4);
}
input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
`;

export interface SecretPairUriInputProps {
  readonly disabled?: boolean;
  readonly capturedNodeLabel?: string | null;
  parsePairUri(uri: string): Promise<PairPreview>;
  onParsed(preview: PairPreview): void;
  onError(message: string): void;
}

/**
 * Closed-ShadowRoot transient credential input.
 * - Never stores raw `pakka://pair?...&token=...` in React state or light DOM.
 * - Scrubs `.value` synchronously upon recognizing `pakka://pair?` before async parsing.
 */
export function SecretPairUriInput({
  disabled = false,
  capturedNodeLabel,
  parsePairUri,
  onParsed,
  onError,
}: SecretPairUriInputProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const callbacksRef = useRef({ parsePairUri, onParsed, onError });
  callbacksRef.current = { parsePairUri, onParsed, onError };

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (
      !host ||
      !attachShadow ||
      !createElement ||
      !appendChild ||
      !setAttribute ||
      !setInputValue
    ) {
      return;
    }
    let input = inputRef.current;
    if (!input) {
      const root = attachShadow(host, { mode: "closed" });
      const style = createElement(document, "style");
      style.textContent = SHADOW_STYLES;
      input = createElement(document, "input") as HTMLInputElement;
      setAttribute(input, "type", "password");
      setAttribute(input, "autocomplete", "off");
      setAttribute(input, "autocapitalize", "off");
      setAttribute(input, "spellcheck", "false");
      setAttribute(
        input,
        "aria-label",
        "配对链接（粘贴后自动擦除一次性令牌）",
      );
      setAttribute(
        input,
        "placeholder",
        "粘贴 pakka://pair?v=1&node=...（提取指纹后立即自动擦除令牌）",
      );
      appendChild(root, style);
      appendChild(root, input);
      inputRef.current = input;
    }

    const activeInput = input;
    weakSetAdd(secretInputs, activeInput);
    weakMapSet(inputHandlers, activeInput, {
      onRawText(raw: string) {
        const { parsePairUri: parse, onParsed: ok, onError: fail } = callbacksRef.current;
        void consumeSecretPairInput(raw, parse).then(
          (res) => {
            if (res.matched) {
              ok(res.preview);
            }
          },
          (reason: unknown) => {
            fail(reason instanceof Error ? reason.message : "配对链接格式无效或已损坏。");
          },
        );
      },
    });

    if (focusElement && !disabled) {
      focusElement(activeInput);
    }

    return () => {
      setInputValue(activeInput, "");
      weakMapDelete(inputHandlers, activeInput);
      weakSetDelete(secretInputs, activeInput);
    };
  }, []);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || !setAttribute || !removeAttribute) return;
    if (disabled) {
      setAttribute(input, "disabled", "");
    } else {
      removeAttribute(input, "disabled");
    }
    if (capturedNodeLabel && setAttribute) {
      setAttribute(
        input,
        "placeholder",
        `已安全提取节点 ${capturedNodeLabel} 指纹（令牌已从输入框擦除，可粘贴新链接替换）`,
      );
    } else if (setAttribute) {
      setAttribute(
        input,
        "placeholder",
        "粘贴 pakka://pair?v=1&node=...（提取指纹后立即自动擦除令牌）",
      );
    }
  }, [disabled, capturedNodeLabel]);

  return <div ref={hostRef} className="fleet-secret-host" data-secret-pair-host="true" />;
}
