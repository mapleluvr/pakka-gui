import { useLayoutEffect, useRef } from "react";
import type { PairPreview } from "@pakka/gui-tauri-bridge";

// Pre-capture string, URL, collection, event, and DOM intrinsics at module evaluation time,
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
const stopPropagation =
  typeof Event !== "undefined"
    ? (Function.prototype.call.bind(Event.prototype.stopPropagation) as (ev: Event) => void)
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
const keyGetter =
  typeof KeyboardEvent !== "undefined"
    ? Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, "key")?.get
    : undefined;
const getEventKey = keyGetter
  ? (Function.prototype.call.bind(keyGetter) as (ev: KeyboardEvent) => string)
  : null;

const clipboardObj =
  typeof navigator !== "undefined" && navigator.clipboard ? navigator.clipboard : null;
const clipboardReadText =
  clipboardObj && typeof clipboardObj.readText === "function"
    ? (Function.prototype.call.bind(clipboardObj.readText) as (cb: Clipboard) => Promise<string>)
    : null;
const NativePromise = Promise;
const promiseThen = Function.prototype.call.bind(Promise.prototype.then) as <T, R1 = T, R2 = never>(
  p: Promise<T>,
  onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
  onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
) => Promise<R1 | R2>;

interface SecretInputBox {
  readonly input: HTMLInputElement;
  onRawText: ((raw: string) => void) | null;
}

// Module-private WeakMap keyed ONLY by the public shadow-host <div>.
// Neither the closed ShadowRoot nor the inner <input> is ever placed in React state,
// React refs (which are traversable via __reactFiber$), or light DOM attributes.
const secretBoxesByHost = new WeakMap<EventTarget, SecretInputBox>();
const shadowInputsByHost = new WeakMap<EventTarget, HTMLInputElement>();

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

// Install first-responder window capture gatekeeper before any extension code runs.
// For a closed ShadowRoot, window-level composedPath()[0] is the shadow host <div>.
// Calling BOTH stopImmediatePropagation() and stopPropagation() at window capture prevents
// any later window/document/body/ancestor listener from ever observing paste, beforeinput,
// input, keydown, keyup, change, or composition events, while still allowing the browser's
// default editing action on the inner <input> when preventDefault() is NOT called.
if (
  typeof window !== "undefined" &&
  addEventListener &&
  composedPath &&
  stopImmediatePropagation &&
  stopPropagation
) {
  type GuardedKind = "paste" | "keydown" | "input" | "block";
  const guardedSpecs: ReadonlyArray<readonly [string, GuardedKind]> = [
    ["paste", "paste"],
    ["beforeinput", "block"],
    ["input", "input"],
    ["change", "input"],
    ["keydown", "keydown"],
    ["keypress", "block"],
    ["keyup", "block"],
    ["textInput", "block"],
    ["compositionstart", "block"],
    ["compositionupdate", "block"],
    ["compositionend", "block"],
  ];

  const makeGatekeeper = (kind: GuardedKind): EventListener => (event: Event) => {
    const path = composedPath(event);
    const origin = path.length > 0 ? path[0] : null;
    if (!origin || typeof origin !== "object") return;
    const box = weakMapGet(secretBoxesByHost, origin);
    if (!box) return;

    stopImmediatePropagation(event);
    stopPropagation(event);

    const onRawText = box.onRawText;
    if (!onRawText) return;

    if (kind === "paste" && preventDefault && getClipboardData && getTransferData) {
      preventDefault(event);
      const dt = getClipboardData(event as ClipboardEvent);
      if (dt) {
        const pasted = getTransferData(dt, "text/plain");
        if (setInputValue) {
          setInputValue(box.input, "");
        }
        onRawText(pasted);
      }
      return;
    }

    if (kind === "keydown" && getInputValue && setInputValue && preventDefault && getEventKey) {
      if (getEventKey(event as KeyboardEvent) === "Enter") {
        preventDefault(event);
        const current = stringTrim(getInputValue(box.input));
        setInputValue(box.input, "");
        if (current) {
          onRawText(current);
        }
      }
      return;
    }

    if (kind === "input" && getInputValue && setInputValue) {
      const current = getInputValue(box.input);
      const candidate = stringTrim(current);
      if (isReadyFullPairUri(candidate)) {
        // Scrub the DOM input synchronously before crossing any async boundary.
        setInputValue(box.input, "");
        onRawText(candidate);
      }
    }
  };

  for (const [type, kind] of guardedSpecs) {
    addEventListener(window, type, makeGatekeeper(kind), true);
  }
}

export type ConsumeSecretResult =
  | { readonly matched: false }
  | { readonly matched: true; readonly preview: PairPreview };

/**
 * Hardened pair URI intake: uses pre-captured string and Promise intrinsics so shared-realm
 * prototype hooks (e.g. `String.prototype.trim` / `startsWith` / `Promise.prototype.then`)
 * cannot observe the token.
 */
export function consumeSecretPairInput(
  raw: string,
  parsePairUri: (uri: string) => Promise<PairPreview>,
): Promise<ConsumeSecretResult> {
  const trimmed = stringTrim(raw);
  if (!stringStartsWith(trimmed, "pakka://pair?")) {
    return new NativePromise((resolve) => resolve({ matched: false }));
  }
  return new NativePromise((resolve, reject) => {
    promiseThen(
      parsePairUri(trimmed),
      (preview) => resolve({ matched: true, preview }),
      reject,
    );
  });
}

export function consumeClipboardPairInput(
  parsePairUri: (uri: string) => Promise<PairPreview>,
): Promise<ConsumeSecretResult> {
  if (!clipboardObj || !clipboardReadText) {
    return new NativePromise((_, reject) =>
      reject(new Error("当前环境不支持直接读取剪贴板，请在上方安全框粘贴配对链接。")),
    );
  }
  return new NativePromise((resolve, reject) => {
    promiseThen(
      clipboardReadText(clipboardObj),
      (raw) => {
        promiseThen(
          consumeSecretPairInput(raw, parsePairUri),
          (res) => {
            if (!res.matched) {
              reject(new Error("剪贴板中未检测到有效的 pakka://pair? 配对链接。"));
              return;
            }
            resolve(res);
          },
          reject,
        );
      },
      reject,
    );
  });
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

function mountSecretHost(
  host: HTMLDivElement,
  onRawText: (raw: string) => void,
  disabled: boolean,
): void {
  if (!attachShadow || !createElement || !appendChild || !setAttribute || !setInputValue) {
    return;
  }
  let input = weakMapGet(shadowInputsByHost, host);
  if (!input) {
    const root = attachShadow(host, { mode: "closed" });
    const style = createElement(document, "style");
    style.textContent = SHADOW_STYLES;
    input = createElement(document, "input") as HTMLInputElement;
    setAttribute(input, "type", "password");
    setAttribute(input, "autocomplete", "off");
    setAttribute(input, "autocapitalize", "off");
    setAttribute(input, "spellcheck", "false");
    setAttribute(input, "aria-label", "配对链接（粘贴后自动擦除一次性令牌）");
    setAttribute(
      input,
      "placeholder",
      "粘贴 pakka://pair?v=1&node=...（提取指纹后立即自动擦除令牌）",
    );
    appendChild(root, style);
    appendChild(root, input);
    weakMapSet(shadowInputsByHost, host, input);
  }
  const box: SecretInputBox = { input, onRawText };
  weakMapSet(secretBoxesByHost, host, box);
  if (focusElement && !disabled) {
    focusElement(box.input);
  }
}

function updateSecretHost(
  host: HTMLDivElement,
  disabled: boolean,
  capturedNodeLabel?: string | null,
): void {
  const box = weakMapGet(secretBoxesByHost, host);
  if (!box || !setAttribute || !removeAttribute) return;
  if (disabled) {
    setAttribute(box.input, "disabled", "");
  } else {
    removeAttribute(box.input, "disabled");
  }
  setAttribute(
    box.input,
    "placeholder",
    capturedNodeLabel
      ? `已安全提取节点 ${capturedNodeLabel} 指纹（令牌已从输入框擦除，可粘贴新链接替换）`
      : "粘贴 pakka://pair?v=1&node=...（提取指纹后立即自动擦除令牌）",
  );
}

function unmountSecretHost(host: HTMLDivElement): void {
  const box = weakMapGet(secretBoxesByHost, host);
  if (!box) return;
  if (setInputValue) {
    setInputValue(box.input, "");
  }
  box.onRawText = null;
  // Keep WeakMap entry only if host stays in DOM; on unmount scrub & delete so no stale handler remains.
  weakMapDelete(secretBoxesByHost, host);
}

export interface SecretPairUriInputProps {
  readonly disabled?: boolean;
  readonly capturedNodeLabel?: string | null;
  parsePairUri(uri: string): Promise<PairPreview>;
  onParsed(preview: PairPreview): void;
  onError(message: string): void;
}

/**
 * Closed-ShadowRoot transient credential input.
 * - Never stores the closed ShadowRoot, inner <input>, or raw `pakka://pair?` string
 *   in React state, React refs, or light DOM (preventing __reactFiber$ traversal leaks).
 * - Blocks shared-realm window/document listeners at window capture via shadow-host matching.
 * - Scrubs `.value` synchronously upon recognizing a complete URI or pressing Enter.
 */
export function SecretPairUriInput({
  disabled = false,
  capturedNodeLabel,
  parsePairUri,
  onParsed,
  onError,
}: SecretPairUriInputProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Capture parsePairUri/callbacks directly into the module-private WeakMap on mount/update;
    // no mutable callback ref or inner DOM reference is ever stored on the React Fiber.
    mountSecretHost(
      host,
      (raw: string) => {
        void consumeSecretPairInput(raw, parsePairUri).then(
          (res) => {
            if (res.matched) {
              onParsed(res.preview);
            } else {
              onError("配对链接必须以 pakka://pair? 开头。");
            }
          },
          (reason: unknown) => {
            onError(reason instanceof Error ? reason.message : "配对链接格式无效或已损坏。");
          },
        );
      },
      disabled,
    );
    return () => {
      unmountSecretHost(host);
    };
  }, [parsePairUri, onParsed, onError]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    updateSecretHost(host, disabled, capturedNodeLabel);
  }, [disabled, capturedNodeLabel]);

  return <div ref={hostRef} className="fleet-secret-host" data-secret-pair-host="true" />;
}
