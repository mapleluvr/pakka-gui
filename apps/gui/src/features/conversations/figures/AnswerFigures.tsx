import { useReply } from "./reply.js";
import {
  createContext,
  useRef,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import Markdown, { type Components } from "react-markdown";
import { Slider } from "@astryxdesign/core/Slider";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import type { AnswerOrigin } from "./progress.js";
import { Illustration } from "./pictures.js";
import { geometryOf } from "./geometry.js";
import { presentations } from "./presentations.js";
import type { PakkaConnection } from "../../../integrations/pakka/connection.js";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Button } from "@astryxdesign/core/Button";
import type {
  Declaration,
  Quiz,
  Range,
  Vector,
  Metric,
  Drawing,
  ModFigure,
} from "./declarations.js";
import { projection, type Slot } from "./compile.js";
import { fresh, progress, useProgress, type Progress } from "./progress.js";
import "./figures.css";

const Context = createContext<{
  slots: Slot[];
  state: Progress;
  connection: PakkaConnection;
  origin: AnswerOrigin;
} | null>(null);
const sign = (x: number) => (x > 0 ? "+" + x : String(x));
function Parameter({ range, state }: { range: Range; state: Progress }) {
  const [value, update, saved] = useProgress(state, range);
  return (
    <div className="answer-range" data-parameter={range.id}>
      <Slider
        label={range.label}
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={update}
        valueDisplay="text"
        formatValue={sign}
        marks={[
          { value: range.min, label: String(range.min) },
          ...(range.min < 0 && range.max > 0 && range.min % range.step === 0
            ? [{ value: 0, label: "0" }]
            : []),
          { value: range.max, label: String(range.max) },
        ]}
      />
      {state.key && !saved && <small>未能保存在此设备，仅在此页可用。</small>}
    </div>
  );
}
function measure(item: Metric | Vector, x: number) {
  const result = x * item.scale + item.offset;
  return Number(result.toPrecision(12));
}
function VectorPlot({ item, x, extent }: { item: Vector; x: number; extent: number }) {
  const value = measure(item, x);
  const distance = Math.abs(value) / extent;
  const length = Math.min(distance, 1) * 98;
  const tip = Math.min(9, length);
  const words = value === 0 ? "零" : value > 0 ? "向右" : "向左";
  return (
    <div className="answer-vector" data-value={value}>
      <strong>{item.title}</strong>
      <svg viewBox="0 0 224 42" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="1" opacity=".3">
          <path d="M14 21H210 M14 16v10 M63 18v6 M112 6v30 M161 18v6 M210 16v10" />
        </g>
        <g transform={`translate(112 21) scale(${value < 0 ? -1 : 1} 1)`} fill="currentColor">
          {value !== 0 && <path d={`M0 -2H${length - tip}v-5L${length} 0l-${tip} 7v-5H0Z`} />}
          <circle r="3.5" />
        </g>
      </svg>
      <div>
        {item.label} <b>{sign(value)}</b> · {words}
        {distance > 1 ? "（超出刻度）" : ""}
      </div>
      <small>{item.alt}</small>
    </div>
  );
}
function Comparison({
  group,
  state,
}: {
  group: Extract<Slot, { type: "compare" }>;
  state: Progress;
}) {
  const { range, members } = group;
  const [x] = useProgress(state, range);
  const first = members[0]!;
  const extent =
    Math.max(Math.abs(measure(first, range.min)), Math.abs(measure(first, range.max))) || 1;
  return (
    <div
      className="answer-compare"
      data-joined={group.joined || undefined}
      role="group"
      aria-label={range.label + " " + x}
    >
      {members.map((item) =>
        item.type === "vector" ? (
          <VectorPlot key={item.id} item={item} x={x} extent={extent} />
        ) : (
          <div className="answer-metric" key={item.id}>
            {item.label}
            <b>
              {measure(item, x).toFixed(item.digits)} {item.unit}
            </b>
          </div>
        ),
      )}
    </div>
  );
}
function Exercise({ quiz, state }: { quiz: Quiz; state: Progress }) {
  const [attempt, set, saved] = useProgress(state, quiz);
  const { picks, round, graded } = attempt;
  const count = picks.filter((n) => n >= 0).length;
  const score = quiz.items.filter((q, i) => q.correct === picks[i]).length;
  const wrong = quiz.items.findIndex((q, i) => q.correct !== picks[i]);
  const { value, canSend, send, inspect, text } = useReply(state.key, quiz, attempt, saved);
  const { known, phase } = value;
  const local = quiz.mode === "local";
  const automatic = quiz.mode === "auto" && canSend && (!count || !!attempt.automatic);
  const message = local
    ? "只在这里判题，不发送给模型。"
    : known && known.status !== "unknown"
      ? {
          done: "已送达 · 已回答",
          placed: "已送达",
          unanswered: "已送达 · 未获回答",
          queued: "已送达 · 排队中",
        }[known.status]
      : phase === "sending"
        ? "正在发送作答…"
        : phase === "uncertain"
          ? "发送状态待核对，不会重发。"
          : phase === "checking"
            ? "正在核对本轮作答…"
            : phase === "refused"
              ? "未被接收 · 可重新核对"
              : !canSend
                ? graded
                  ? "本页未发送 · 当前只能本地判题"
                  : "仅本地判题 · 当前无法发送"
                : graded
                  ? "本轮尚未发送"
                  : automatic
                    ? "完成后自动发送作答到本对话。"
                    : "判题后可选择发送到本对话。";
  const root = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const showResult = useRef(false);
  useLayoutEffect(() => {
    if (!showResult.current) return;
    showResult.current = false;
    const block = graded ? result.current : root.current;
    block?.focus({ preventScroll: true });
    block?.scrollIntoView({ block: graded ? "nearest" : "start" });
  }, [graded]);
  function jump() {
    const target =
      root.current?.querySelectorAll<HTMLElement>(".answer-question")[Math.max(0, wrong)];
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }
  return (
    <div
      className="answer-quiz"
      role="group"
      aria-label={quiz.title}
      data-quiz={quiz.id}
      ref={root}
      tabIndex={-1}
    >
      <div className="answer-quiz-head">
        <strong>{quiz.title}</strong>
        <span role="status">
          {graded ? "答对 " + score : "已选 " + count} / {quiz.items.length}
        </span>
      </div>
      <small>
        {message}
        {state.key && !saved ? "未能保存在此设备。" : !state.key ? "归档前仅暂存。" : null}
      </small>
      {quiz.items.map((q, i) => {
        const selected = picks[i]!;
        const label = i + 1 + ". " + q.question;
        return (
          <div key={i} className="answer-question" tabIndex={-1}>
            {graded ? (
              <>
                <strong>{label}</strong>
                <div>
                  我选：{q.options[selected]} ·{" "}
                  <b>{selected === q.correct ? "正确" : "答案：" + q.options[q.correct]}</b>
                </div>
                <div className="answer-explanation">{q.explanation}</div>
              </>
            ) : (
              <>
                <div className="answer-question-title" aria-hidden="true">
                  {label}
                </div>
                <RadioList
                  label={label}
                  isLabelHidden
                  value={selected === -1 ? "" : String(selected)}
                  onChange={(s) => {
                    const next = picks.slice();
                    next[i] = Number(s);
                    set({ ...attempt, picks: next, automatic });
                  }}
                >
                  {q.options.map((option, index) => (
                    <RadioListItem
                      key={index}
                      value={String(index)}
                      label={
                        <span className="answer-option">
                          {String.fromCharCode(65 + index)}. {option}
                        </span>
                      }
                    />
                  ))}
                </RadioList>
              </>
            )}
          </div>
        );
      })}

      {graded ? (
        <div className="answer-verdict" ref={result} tabIndex={-1}>
          <div role="status">
            <strong>
              第 {round} 轮 · 答对 {score} / {quiz.items.length}
            </strong>
            　{message}
          </div>
          {known && known.status !== "unknown" && (
            <details>
              <summary>查看送达记录</summary>
              <div>{known.text ?? "已收到本轮输入，完整内容可到「我的输入」核对。"}</div>
              {known.text && known.text !== text && <div>本次送达的选择与本页不同。</div>}
              <div>回执 {known.receiptId}</div>
            </details>
          )}
          {!local && !known && canSend && (
            <details>
              <summary>将发送的内容</summary>
              <div>{text}</div>
            </details>
          )}
          <div className="answer-finish">
            {canSend && (
              <Button
                label="把作答发给模型"
                onClick={(event) => {
                  if (event.isTrusted) result.current?.focus({ preventScroll: true });
                  void send(event);
                }}
              />
            )}
            {!local &&
              state.key &&
              (phase === "uncertain" ||
                phase === "refused" ||
                phase === "blocked" ||
                known?.status === "placed" ||
                known?.status === "queued") && (
                <Button
                  label="核对发送状态"
                  variant="ghost"
                  onClick={() => {
                    result.current?.focus({ preventScroll: true });
                    void inspect();
                  }}
                />
              )}
            <Button
              label={wrong >= 0 ? "看第一道错题" : "查看解析"}
              variant="ghost"
              onClick={jump}
            />
            <Button
              label="再做一次"
              isDisabled={phase === "uncertain" || phase === "sending" || phase === "checking"}
              variant="ghost"
              onClick={() => {
                showResult.current = true;
                set(fresh(quiz, round + 1));
              }}
            />
          </div>
        </div>
      ) : (
        <>
          {automatic && count === quiz.items.length && (
            <details>
              <summary>将发送的内容</summary>
              <div>{text}</div>
            </details>
          )}
          <Button
            label={automatic ? "完成并发送作答" : "查看结果"}
            isDisabled={count !== quiz.items.length}
            onClick={(event) => {
              if (count !== quiz.items.length) return;
              showResult.current = true;
              set({ ...attempt, graded: true });
              if (automatic) void send(event);
            }}
          />
        </>
      )}
    </div>
  );
}
function Artwork({ spec, connection }: { spec: Drawing | ModFigure; connection: PakkaConnection }) {
  const [open, toggle] = useState(false);
  const catalogue = presentations(connection);
  const revision = useSyncExternalStore(catalogue.subscribe, catalogue.snapshot);
  const art = useMemo(() => {
    const data = spec.type === "svg" ? spec : catalogue.resolve(spec);
    return data && { title: data.title, image: geometryOf(data.svg, spec.alt) };
  }, [catalogue, spec, revision]);
  if (!art?.image)
    return (
      <div className="answer-caption">
        {spec.type === "svg" ? spec.title + "：" : ""}
        {spec.alt}
      </div>
    );
  return (
    <figure className="answer-art">
      <div className="answer-quiz-head">
        <strong>{art.title}</strong>
        <Button label="放大" variant="ghost" onClick={() => toggle(true)} />
      </div>
      <div className="answer-drawing">{art.image}</div>
      <figcaption>{spec.alt}</figcaption>
      {open && (
        <Dialog
          isOpen
          onOpenChange={toggle}
          aria-label={art.title}
          width="min(1100px,calc(100vw - 20px))"
          maxHeight="calc(100dvh - 24px)"
          className="gui-modal"
          padding={3}
        >
          <div className="answer-quiz-head">
            <strong>{art.title}</strong>
            <Button label="关闭" variant="ghost" onClick={() => toggle(false)} />
          </div>
          <div
            className="answer-drawing answer-enlarged"
            tabIndex={0}
            role="region"
            aria-label="放大图"
          >
            {art.image}
          </div>
        </Dialog>
      )}
    </figure>
  );
}
const Figure = memo(function Figure({
  slot,
  state,
  connection,
  origin,
}: {
  slot: Slot;
  state: Progress;
  connection: PakkaConnection;
  origin: AnswerOrigin;
}) {
  if (typeof slot === "string") return <small>{slot}</small>;
  switch (slot.type) {
    case "range":
      return <Parameter range={slot} state={state} />;
    case "compare":
      return <Comparison group={slot} state={state} />;
    case "image":
      return <Illustration spec={slot} origin={origin} />;
    case "extension":
    case "svg":
      return <Artwork spec={slot} connection={connection} />;
    case "quiz":
      return <Exercise quiz={slot} state={state} />;
  }
});
const section: Components["section"] = ({ node, children }) => {
  const context = useContext(Context);
  const index = node?.properties["data-answer-slot"];
  const slot = typeof index === "number" && context?.slots[index];
  return context && slot ? (
    <Figure
      key={
        typeof slot === "string" ? "text" : slot.type === "compare" ? slot.members[0]?.id : slot.id
      }
      slot={slot}
      state={context.state}
      connection={context.connection}
      origin={context.origin}
    />
  ) : (
    <section>{children}</section>
  );
};
const focusHandoff = new WeakMap<
  Progress,
  { key: string; selector: string; index: number; until: number }
>();
function useHandoffFocus(session?: Progress, prior?: Progress) {
  const passage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = passage.current;
    if (!body) return;
    if (prior) {
      const hint = focusHandoff.get(prior);
      focusHandoff.delete(prior);
      if (
        hint &&
        hint.until > performance.now() &&
        document.activeElement === document.body &&
        document.hasFocus()
      ) {
        const group = body.querySelector(hint.key);
        const receiving = group?.querySelectorAll<HTMLElement>(hint.selector)[hint.index];
        if (receiving) {
          receiving.setAttribute("data-reading-handoff", "");
          try {
            receiving.focus({ preventScroll: true });
          } finally {
            receiving.removeAttribute("data-reading-handoff");
          }
        }
      }
    }
    if (!session) return;
    return () => {
      const active = document.activeElement;
      if (!active || !body.contains(active)) return;
      const group = active.closest<HTMLElement>("[data-quiz],[data-parameter]");
      if (!group) return;
      const key = group.dataset.quiz
        ? "[data-quiz=" + group.dataset.quiz + "]"
        : "[data-parameter=" + group.dataset.parameter + "]";
      const selector = active.matches("input[type=radio]")
        ? "input[type=radio]"
        : active.matches("[role=slider]")
          ? "[role=slider]"
          : ".answer-verdict";
      const index = Array.from(group.querySelectorAll(selector)).indexOf(active);
      if (index >= 0)
        focusHandoff.set(session, { key, selector, index, until: performance.now() + 3000 });
    };
  }, [session, prior]);
  return passage;
}
export function AnswerFigures({
  text,
  original,
  session,
  prior,
  copy,
  components,
  plugins,
  connection,
  origin,
}: {
  origin: AnswerOrigin;
  connection: PakkaConnection;
  text: string;
  original?: string;
  session?: Progress;
  prior?: Progress;
  copy: RefObject<(() => string) | null>;
  components: Components;
  plugins: NonNullable<Parameters<typeof Markdown>[0]["remarkPlugins"]>;
}) {
  const state = useMemo(() => session ?? progress(original, prior), [original, session, prior]);
  const cache = useMemo(() => new Map<string, Declaration | string>(), [state]);
  const plan = projection(text, !!original, cache);
  const passage = useHandoffFocus(session, prior);
  useLayoutEffect(() => {
    copy.current = plan.readable;
    return () => {
      copy.current = null;
    };
  }, [copy, plan]);
  return (
    <Context.Provider value={{ slots: plan.slots, state, connection, origin }}>
      <div className="markdown-body" ref={passage}>
        <Markdown
          skipHtml
          components={{ ...components, section }}
          remarkPlugins={[...plugins, plan.compile]}
        >
          {text}
        </Markdown>
      </div>
    </Context.Provider>
  );
}
