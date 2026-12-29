import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { UiMaterial } from "@pakka/gui-sdk";
import { createReceiptReview, type ReceiptReview, type ReceiptMode } from "@pakka/gui-sdk/receiver";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Button } from "@astryxdesign/core/Button";
import { UiIcon } from "../../sdk/icons.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { confirmExchange, previewExchange } from "./exchange.js";
import { registryFor, type Editor, type Review, type MaterialRegistry } from "./registry.js";
import "./materials.css";

export function Frame({
  title,
  close,
  children,
  footer,
}: {
  title: string;
  close(): void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog
      className="gui-modal"
      isOpen
      onOpenChange={(v) => {
        if (!v) close();
      }}
      aria-label={title}
      width="min(500px, calc(100vw - 24px))"
      maxHeight="min(730px, calc(100dvh - 24px))"
    >
      <div className="material-frame">
        <header className="pane-heading">
          <h2>{title}</h2>
          <button type="button" className="icon-button" aria-label="关闭材料面板" onClick={close}>
            <UiIcon name="close" />
          </button>
        </header>
        <div className="material-body" tabIndex={0} role="region" aria-label={title + "内容"}>
          {children}
        </div>
        {footer && <footer>{footer}</footer>}
      </div>
    </Dialog>
  );
}
export function Rendition({
  bytes,
  mediaType,
  paint = false,
}: {
  bytes: Uint8Array;
  mediaType: string;
  paint?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<{ bytes: Uint8Array; url: string }>();
  useEffect(() => {
    if (mediaType !== "image/png") return;
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mediaType }));
    setImage({ bytes, url });
    const c = canvas.current;
    const img = new Image();
    if (c) {
      img.onload = () => {
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
      };
      img.src = url;
    }
    return () => {
      img.onload = null;
      URL.revokeObjectURL(url);
      if (c) c.width = 0;
    };
  }, [bytes, mediaType, paint]);
  if (mediaType === "text/plain") return <blockquote>{new TextDecoder().decode(bytes)}</blockquote>;
  if (paint) return <canvas ref={canvas} aria-label="选区原像素" />;
  return image?.bytes === bytes ? <img src={image.url} alt="待核对的局部图" /> : null;
}
const idle = () => undefined;
const detached = () => () => {};
function useReview(hub: MaterialRegistry, review: Review) {
  const { editors } = useSyncExternalStore(hub.subscribe, hub.getSnapshot);
  const [editor, select] = useState<Editor | undefined>(review.picked?.editor);
  const [active, setDecision] = useState<{
    decision: ReceiptReview;
    receipt: Awaited<ReturnType<typeof previewExchange>>["receipt"];
  }>();
  const decision = active?.decision;
  const [error, setIssue] = useState("");
  const [working, setWorking] = useState(false);
  const [colors, setColors] = useState<string[]>();
  const live = review.choice.current;
  const guard = useRef(false);
  const current = editor && editors.includes(editor) ? editor : undefined;
  useEffect(() => {
    if (!current || review.action) return;
    const ac = new AbortController();
    const signal = AbortSignal.any([current.signal, review.signal, ac.signal]);
    setDecision(undefined);
    setIssue("");
    void previewExchange({ ...current, signal }, review.choice, review.picked?.version).then(
      (p) => {
        if (signal.aborted) return;
        const receiver = createReceiptReview({
          signal,
          submit: (mode) => confirmExchange(p, mode),
        });
        receiver.subscribe(() => {
          if (receiver.getSnapshot().phase === "accepted" && live()) hub.back(current);
        });
        setDecision({ decision: receiver, receipt: p.receipt });
      },
      () => {
        if (!signal.aborted)
          setIssue("当前材料或原稿暂不能接收。请回到目标对话核对权限和本机草稿，再重新预览。");
      },
    );
    return () => ac.abort();
  }, [current, review, hub, live]);
  const state = useSyncExternalStore(
    decision?.subscribe ?? detached,
    decision?.getSnapshot ?? idle,
  );
  const progress = working || state?.phase === "working";
  const mode = state?.mode ?? "snapshot";
  const ready = review.action || state?.phase === "ready";
  async function approve() {
    if (!ready || guard.current || !live()) return;
    if (!review.action) return decision?.confirm();
    guard.current = true;
    setWorking(true);
    try {
      const result = await hub.inspect(review);
      if (live()) setColors(result);
    } catch {
      if (live()) setIssue("未取得本次选区的颜色。仍可单独分享到草稿。");
    } finally {
      if (live()) setWorking(false);
    }
  }
  const last = active?.receipt();
  const issue =
    state?.phase === "unconfirmed"
      ? last?.state === "unknown" ||
        last?.state === "pending" ||
        current?.journal.getSnapshot().fault
        ? "结果未确认。请回到原对话查原交接，不会重发。"
        : last?.state === "denied"
          ? "本次发布被主机拒绝。请核对权限和版本，原稿已保留。"
          : "当前条件已变，未确认加入。请核对原草稿，再重新预览。"
      : error;
  return {
    decision,
    choose: (e: Editor) => select(hub.choose(review, e)),
    mode,
    setMode: (m: ReceiptMode) => decision?.choose(m),
    current,
    editors,
    issue,
    progress,
    colors,
    approve,
    disabled: !ready || progress || !!issue,
    back: () => current && hub.back(current),
  };
}

function facts(m: UiMaterial) {
  const box = m.region;
  return box
    ? `局部 ${box.width} × ${box.height} · 起点 ${box.x}, ${box.y}`
    : `文字 · ${m.bytes.length} 字节`;
}
/** A second trusted receiver can choose a different presentation without seeing text or editor state. */
function PixelReceiver({ decision, m }: { decision: ReceiptReview; m: UiMaterial }) {
  const { mode, phase } = useSyncExternalStore(decision.subscribe, decision.getSnapshot);
  return (
    <section aria-label="原像素接收板" className="mat-sheet">
      <div className="mat-original" tabIndex={0}>
        <Rendition bytes={m.bytes} mediaType={m.mediaType} paint />
      </div>
      <div className="mat-coords">{facts(m)} · 1:1</div>
      <div className="mat-options">
        <button
          aria-pressed={mode === "snapshot"}
          disabled={phase !== "ready"}
          onClick={() => decision.choose("snapshot")}
        >
          保留副本
        </button>
        <button
          aria-pressed={mode === "reference"}
          disabled={phase !== "ready"}
          onClick={() => decision.choose("reference")}
        >
          仅引用
        </button>
      </div>
      <small>
        {mode === "snapshot"
          ? "来源停用后，在原对话仍可查看。"
          : "联网读取，最长 10 分钟。登录或来源变化可能提前失效。"}
      </small>
    </section>
  );
}
function ReviewPanel({
  hub,
  review,
  connection,
}: {
  hub: MaterialRegistry;
  review: Review;
  connection: PakkaConnection;
}) {
  const controls = useReview(hub, review);
  const { issue, progress, current, editors, colors, mode } = controls;
  const [paint, canvas] = useState(false);
  const m = review.choice.selection;
  const action = review.action;
  const title = action ? action.spec.title : review.picked ? "带回原草稿" : "分享到草稿";
  const label = action ? "允许并提取" : mode === "snapshot" ? "上传并加入副本" : "上传并加入引用";
  const step = action || current;
  const ink = paint && !action && current && controls.decision;
  const destination = current && (
    <div className="mat-target">
      <b>
        {current.title} · #{current.target.conversationId}
      </b>
      <small>
        {connection.nodeName ?? "当前主机"} · {connection.origin} ·{" "}
        {connection.person.name ?? connection.person.id}
      </small>
      <small>Session {current.target.sessionId}</small>
    </div>
  );
  const footer = (
    <>
      {issue ? (
        <p role="alert" className="mat-bound">
          {issue}
        </p>
      ) : (
        current && (
          <small className="mat-bound">
            仅入草稿 · #{current.target.conversationId} {current.title} · {connection.origin}
          </small>
        )
      )}
      <button className="mat-link" onClick={hub.cancel}>
        {colors || issue || progress ? "关闭" : "取消"}
      </button>
      {!colors && issue && current ? (
        <Button label="回到原对话" onClick={controls.back} />
      ) : (
        !colors &&
        step &&
        (ink ? (
          <button
            className="mat-ink-confirm"
            disabled={controls.disabled}
            onClick={() => void ink.confirm()}
          >
            {progress ? "正在核对…" : label}
          </button>
        ) : (
          <Button
            label={progress ? "正在核对…" : label}
            isDisabled={controls.disabled}
            onClick={() => void controls.approve()}
          />
        ))
      )}
    </>
  );
  return (
    <Frame title={title} close={hub.cancel} footer={footer}>
      <div className="mat-title">
        <strong>
          {review.owner.title} · <bdi>{m.resource}</bdi>
        </strong>
        {m.region && (
          <button className="mat-link" onClick={() => canvas(!paint)}>
            {paint ? "适应宽度" : "原像素"}
          </button>
        )}
      </div>
      {ink ? (
        <>
          {destination}
          <PixelReceiver decision={ink} m={m} />
        </>
      ) : (
        <div className={paint ? "mat-original" : "mat-preview"}>
          <Rendition bytes={m.bytes} mediaType={m.mediaType} paint={paint} />
        </div>
      )}
      <p>{m.note}</p>
      <details>
        <summary>
          {facts(m)} · 版本 {m.revision.slice(0, 8)}
        </summary>
        <small>
          {review.owner.extension} / {m.resource} @ {m.revision}
        </small>
      </details>
      {action ? (
        <>
          <p>只把这块局部图交给本机「{action.owner.title}」处理，不包含说明、整图或对话内容。</p>
          {colors && (
            <div className="mat-colors" role="status">
              {colors.map((color, i) => (
                <span key={i}>
                  <i style={{ backgroundColor: color }} />
                  {color}
                </span>
              ))}
            </div>
          )}
        </>
      ) : !hub.host.client ? (
        <p role="status">当前主机未提供材料交接。可继续编辑原草稿。</p>
      ) : (
        <>
          {!current ? (
            <>
              <strong>选择接收对话</strong>
              {editors.length ? (
                editors.map((e) => (
                  <button
                    className="mat-row"
                    key={e.ui.instanceId}
                    onClick={() => controls.choose(e)}
                  >
                    {e.title} · #{e.target.conversationId}
                    <small>Session {e.target.sessionId}</small>
                  </button>
                ))
              ) : (
                <p>请先打开要接收的对话，再回来选择材料。</p>
              )}
            </>
          ) : (
            <>
              {!ink && (
                <>
                  {destination}
                  <fieldset disabled={progress || !controls.decision} className="mat-modes">
                    <legend>加入方式</legend>
                    <label>
                      <input
                        type="radio"
                        checked={mode === "snapshot"}
                        onChange={() => controls.setMode("snapshot")}
                      />
                      <span>
                        保留副本<small>停用来源后，在原对话仍可查看。</small>
                      </span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        checked={mode === "reference"}
                        onChange={() => controls.setMode("reference")}
                      />
                      <span>
                        仅引用
                        <small>每次联网读取，最长 10 分钟。登录或来源变化可能提前失效。</small>
                      </span>
                    </label>
                  </fieldset>
                </>
              )}
              <p className="mat-policy">
                确认后才向该主机上传{m.region ? "局部图" : "文字"}
                和说明。本设备会保存这份草稿，移除最后一份材料后只保留原文至下次编辑或发送。不会自动发送。
              </p>
            </>
          )}
        </>
      )}
    </Frame>
  );
}
export function MaterialReview({ connection }: { connection: PakkaConnection }) {
  const hub = registryFor(connection);
  const { review } = useSyncExternalStore(hub.subscribe, hub.getSnapshot);
  return review ? (
    <ReviewPanel
      key={review.choice.selection.revision}
      hub={hub}
      review={review}
      connection={connection}
    />
  ) : null;
}
