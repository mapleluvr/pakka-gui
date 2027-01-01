import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import type { PocketContentReference, PocketSnapshot } from "@pakka/protocol/pocket";
import { readContent } from "../../../integrations/pakka/content.js";
import { requestSignal } from "../../../integrations/pakka/connection.js";
import { readDenied, recheckReading } from "../answer-read.js";
import { useWithdraw } from "../ReadingState.js";
import type { ContentBindings } from "../TextContent.js";
import type { Picture } from "./declarations.js";
import type { AnswerOrigin } from "./progress.js";

type Entries = PocketSnapshot["entries"];
type Source = { digest: string; name: string; tool: string; reference: PocketContentReference };
const limit = 1024 * 1024;

// Only a completed earlier tool result in this turn can introduce a handle.
// The text and data paths are separate. The image itself need not repeat callId.
function findSource(entries: Entries, origin: AnswerOrigin, ref: string): Source | undefined {
  const end = origin.isLive
    ? entries.length
    : entries.findIndex((row) => row.id === origin.entryId);
  let match: Source | undefined;
  for (let i = end - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (
      entry.kind === "pakka.preview-truncated" ||
      (entry.sourceConversationId ?? entry.conversationId) !== origin.source
    )
      break;
    if (entry.messages.some((m) => m.role === "user")) break;
    for (const [index, message] of entry.messages.entries()) {
      if (
        message.role !== "toolResult" ||
        message.isError !== false ||
        !message.toolName ||
        !message.toolCallId ||
        typeof message.content === "string" ||
        message.content.length !== 2
      )
        continue;
      const [text, image] = message.content;
      if (text?.type !== "text" || image?.type !== "image" || image.mimeType !== "image/png")
        continue;
      const a = text.contentReference,
        b = image.contentReference;
      const prefix = "/model/" + index + "/content/";
      if (
        !a ||
        !b ||
        a.source !== "entry" ||
        b.source !== "entry" ||
        a.entryId !== entry.id ||
        b.entryId !== entry.id ||
        (a.sourceConversationId ?? entry.conversationId) !== origin.source ||
        (b.sourceConversationId ?? entry.conversationId) !== origin.source ||
        a.callId !== message.toolCallId ||
        (b.callId && b.callId !== message.toolCallId) ||
        !a.previewComplete ||
        a.encoding !== "text" ||
        b.encoding !== "base64" ||
        a.path !== prefix + "0/text" ||
        b.path !== prefix + "1/data"
      )
        continue;
      const marker =
        /^pakka-image:1 (img-[a-f0-9]{28}) ([0-9a-f]{64}) ([^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]{1,128})$/.exec(
          text.text,
        );
      if (!marker || marker[1] !== ref || !marker[2]!.startsWith(ref.slice(4))) continue;
      if (match) return;
      match = { digest: marker[2]!, name: marker[3]!, tool: message.toolName, reference: b };
    }
  }
  return match;
}
async function load(bindings: ContentBindings, source: Source, signal: AbortSignal) {
  const { reference, digest } = source;
  if (!reference.byteLength || reference.byteLength > Math.ceil(limit / 3) * 4) throw Error("size");
  let encoded = "",
    offset = 0;
  for (let i = 0; i < 24; i++) {
    const part = await readContent({ ...bindings, reference }, offset, signal);
    encoded += part.text;
    if (encoded.length > Math.ceil(limit / 3) * 4) throw Error("size");
    offset = part.nextOffset;
    if (part.complete) break;
  }
  if (offset !== reference.byteLength) throw Error("incomplete");
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  const width = header.getUint32(16),
    height = header.getUint32(20);
  if (
    bytes.length > limit ||
    !width ||
    !height ||
    width > 4096 ||
    height > 4096 ||
    width * height > 8000000 ||
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(12) !== 0x49484452
  )
    throw Error("png");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  signal.throwIfAborted();
  if (Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("") !== digest)
    throw Error("digest");
  return new Blob([bytes], { type: "image/png" });
}

function shelf(bindings: ContentBindings, withdraw?: () => void) {
  const retained = new Map<string, Promise<Blob>>();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    requestSignal(bindings.ui.signal, bindings.connection),
  ]);
  return {
    stop: () => controller.abort(),
    read(key: string, source: Source) {
      let task = retained.get(key);
      if (!task) {
        if (retained.size >= 12) return Promise.reject(Error("limit"));
        task = load(bindings, source, AbortSignal.any([signal, AbortSignal.timeout(12000)])).catch(
          (error) => {
            if (!signal.aborted && readDenied(error))
              void recheckReading(bindings, signal, withdraw);
            throw error;
          },
        );
        retained.set(key, task);
      }
      return task;
    },
    retry(key: string) {
      retained.delete(key);
    },
  };
}
const Pictures = createContext<{ entries: Entries; cache: ReturnType<typeof shelf> } | null>(null);
export function PictureSources({
  entries,
  bindings,
  children,
}: {
  entries: Entries;
  bindings: ContentBindings;
  children: ReactNode;
}) {
  const withdraw = useWithdraw();
  const { connection, ui, conversation } = bindings;
  const cache = useMemo(
    () => shelf({ connection, ui, conversation }, withdraw),
    [connection, ui, conversation, withdraw],
  );
  useEffect(() => cache.stop, [cache]);
  const value = useMemo(() => ({ cache, entries }), [cache, entries]);
  return <Pictures.Provider value={value}>{children}</Pictures.Provider>;
}
export function Illustration({ spec, origin }: { spec: Picture; origin: AnswerOrigin }) {
  const resource = useContext(Pictures);
  const source = resource && findSource(resource.entries, origin, spec.ref);
  return (
    <figure className="answer-picture">
      {spec.title && <strong>{spec.title}</strong>}
      {resource && source ? (
        <Copy key={JSON.stringify(source)} cache={resource.cache} source={source} alt={spec.alt} />
      ) : (
        <small>当前记录未能核对图源 · {spec.ref}</small>
      )}
      <figcaption>{spec.alt}</figcaption>
    </figure>
  );
}
function Copy({
  cache,
  source,
  alt,
}: {
  cache: ReturnType<typeof shelf>;
  source: Source;
  alt: string;
}) {
  const [image, setImage] = useState<string | null>();
  const [open, show] = useState(false);
  const [attempt, retry] = useState(0);
  const key = JSON.stringify(source);
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    setImage(undefined);
    void cache.read(key, source).then(
      (blob) => {
        if (!disposed) setImage((url = URL.createObjectURL(blob)));
      },
      () => {
        if (!disposed) setImage(null);
      },
    );
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [cache, key, attempt]);
  const content = image ? <img src={image} alt={alt} onError={() => setImage(null)} /> : null;
  return (
    <>
      <div className="answer-drawing answer-raster">
        {content ?? (image === null ? "未能核对图片" : "正在核对图片…")}
      </div>
      <div className="answer-source">
        <details>
          <summary>图源 · {source.name}</summary>
          <div>
            {source.tool} · 记录 {source.reference.entryId} · 版本 {source.reference.revision}
          </div>
          <div>PNG · SHA-256 {source.digest}</div>
          {image && <div>已收到副本。模型是否看过图片未核实。</div>}
        </details>
        {image ? (
          <Button label="放大" variant="ghost" onClick={() => show(true)} />
        ) : image === null ? (
          <Button
            label="重新核对"
            variant="ghost"
            onClick={() => {
              cache.retry(key);
              retry((n) => n + 1);
            }}
          />
        ) : null}
      </div>
      {open && content && (
        <Dialog
          isOpen
          onOpenChange={show}
          aria-label={source.name}
          width="min(1100px,calc(100vw - 20px))"
          maxHeight="calc(100dvh - 24px)"
          className="gui-modal"
          padding={3}
        >
          <div className="answer-quiz-head">
            <strong>{source.name}</strong>
            <Button label="关闭" variant="ghost" onClick={() => show(false)} />
          </div>
          <div
            className="answer-drawing answer-enlarged"
            tabIndex={0}
            role="region"
            aria-label="放大图"
          >
            {content}
          </div>
        </Dialog>
      )}
    </>
  );
}
