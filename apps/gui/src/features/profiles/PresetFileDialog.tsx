import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter, LayoutHeader } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import {
  agentPresetFileSchema,
  decodePresetFile,
  maxAgentPresets,
  type AgentPresetFile,
  type PresetEdit,
  type PresetRow,
} from "@pakka/protocol/webui";
import { exactModel } from "../conversations/modelCatalog.js";
import { requestSignal, type PakkaConnection } from "../../integrations/pakka/connection.js";
import type { UiContext } from "@pakka/webui-sdk";

export function nameKey(name: string) {
  return name.normalize("NFKC").toLowerCase();
}
function uniqueName(name: string, reserve: Set<string>) {
  if (!reserve.has(nameKey(name))) {
    reserve.add(nameKey(name));
    return name;
  }
  for (let number = 1; number <= 2 * maxAgentPresets + 1; number++) {
    const suffix = number === 1 ? " 副本" : ` 副本 ${number}`;
    const candidate = name.slice(0, 96 - suffix.length).trimEnd() + suffix;
    const key = nameKey(candidate);
    if (!reserve.has(key)) {
      reserve.add(key);
      return candidate;
    }
  }
  throw new Error("没有可用的副本名称。");
}

export function PresetFileDialog({
  operation,
  presets,
  selected,
  close,
  importEdits,
  busy,
  error,
  ui,
  connection,
}: {
  operation: "import" | "export";
  presets: readonly PresetRow[];
  selected?: PresetRow;
  close(): void;
  importEdits(edits: readonly PresetEdit[]): Promise<boolean>;
  busy: boolean;
  error: string;
  ui: UiContext;
  connection: PakkaConnection;
}) {
  const [strip, setStrip] = useState(true);
  const [scope, setScope] = useState(selected ? "single" : "all");
  const [input, setInput] = useState("");
  const [strategy, setStrategy] = useState<Record<number, "copy" | "overwrite" | "skip">>({});
  const [problem, setProblem] = useState("");
  const [availability, setAvailability] = useState<Record<string, boolean | undefined>>({});
  const [notice, setNotice] = useState("");
  const [publishedPlugins, setPublishedPlugins] = useState<ReadonlySet<string> | null>(null);
  const inputFile = useRef<HTMLInputElement>(null);
  const parse = useMemo((): { file: AgentPresetFile | null; error: string } => {
    if (!input.trim()) return { file: null, error: "" };
    try {
      if (input.length > 1024 * 1024) throw new Error("文件超过 1 MiB。");
      return { file: decodePresetFile(JSON.parse(input)), error: "" };
    } catch (cause) {
      return {
        file: null,
        error: cause instanceof SyntaxError ? "JSON 格式无效。" : "Preset 文件内容无效或超出容量。",
      };
    }
  }, [input]);
  const modelKeys = [
    ...new Set(parse.file?.presets.map((row) => row.values.model).filter(Boolean) ?? []),
  ];
  const modelIdentity = JSON.stringify(modelKeys);
  useEffect(() => {
    setAvailability({});
    const controller = new AbortController();
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), controller.signal]);
    const keys = JSON.parse(modelIdentity) as string[];
    void (async () => {
      for (const key of keys) {
        if (signal.aborted) break;
        try {
          const model = await exactModel(connection, key, signal);
          if (!signal.aborted)
            setAvailability((current) => ({
              ...current,
              [key]: model.authentication === "configured",
            }));
        } catch {
          if (!signal.aborted) setAvailability((current) => ({ ...current, [key]: false }));
        }
      }
    })();
    return () => controller.abort();
  }, [modelIdentity, ui.signal, connection]);
  useEffect(() => {
    if (operation !== "import") return;
    const controller = new AbortController();
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), controller.signal]);
    void connection.extensions
      .list(undefined, { signal })
      .then((registrations) => {
        if (!signal.aborted)
          setPublishedPlugins(
            new Set(
              registrations
                .filter(({ facet, phase }) => facet === "agent" && phase === "ready")
                .map(({ manifest }) => manifest.id),
            ),
          );
      })
      .catch(() => {});
    return () => controller.abort();
  }, [connection, operation, ui.signal]);
  const exporting = scope === "single" && selected ? [selected] : presets;
  const exportJson = JSON.stringify(
    {
      schema: agentPresetFileSchema,
      presets: exporting.map(({ name, description, values }) => {
        const { cwd, ...portable } = values;
        return { name, description, values: strip ? portable : { ...portable, cwd } };
      }),
    },
    null,
    2,
  );
  async function load(file: File | undefined) {
    if (!file || busy) return;
    setProblem("");
    if (file.size > 1024 * 1024) {
      setProblem("文件超过 1 MiB。");
      return;
    }
    try {
      setInput(await file.text());
      setStrategy({});
    } catch {
      setProblem("无法读取此文件。");
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([exportJson], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${scope === "single" && selected ? selected.name.replace(/[^\p{L}\p{N}._-]+/gu, "-") : "pakka-agent-presets"}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const imported = parse.file?.presets ?? [];
  const existing = new Map(presets.map((row) => [nameKey(row.name), row]));
  const plan = [] as PresetEdit[];
  const names = new Set(existing.keys());
  const overwritten = new Set<string>();
  let duplicateOverwrite = false;
  for (const [index, row] of imported.entries()) {
    if (strategy[index] === "skip") continue;
    const collision = existing.get(nameKey(row.name));
    const values = { ...row.values, cwd: row.values.cwd ?? null };
    if (collision && strategy[index] === "overwrite") {
      if (overwritten.has(collision.id)) duplicateOverwrite = true;
      overwritten.add(collision.id);
      plan.push({
        kind: "update",
        id: collision.id,
        expectedRevision: collision.revision,
        name: row.name,
        description: row.description,
        values: {
          ...values,
          cwd: row.values.cwd === undefined ? collision.values.cwd : values.cwd,
        },
      });
    } else
      plan.push({
        kind: "create",
        id: `import-${index}`,
        name: uniqueName(row.name, names),
        description: row.description,
        values,
      });
  }
  async function submit() {
    const edits = plan.map((edit) =>
      edit.kind === "create" ? { ...edit, id: crypto.randomUUID() } : edit,
    );
    if (await importEdits(edits)) close();
  }
  return (
    <Dialog
      className="gui-modal"
      isOpen
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      width="min(720px, calc(100vw - 24px))"
      aria-label={operation === "import" ? "导入 Agent Presets" : "导出 Agent Presets"}
    >
      <Layout
        header={
          <LayoutHeader>
            <h2>{operation === "import" ? "导入 Agent Presets" : "导出 Agent Presets"}</h2>
          </LayoutHeader>
        }
        content={
          <LayoutContent label="Preset JSON 文件" className="profile-dialog-content">
            <div className="profile-dialog-flow">
              {operation === "export" ? (
                <>
                  <Selector
                    label="导出范围"
                    value={scope}
                    onChange={setScope}
                    presentation="adaptive"
                    controlClassName="profile-control"
                    options={[
                      ...(selected ? [{ value: "single", label: selected.name }] : []),
                      { value: "all", label: `全部 Presets（${presets.length}）` },
                    ]}
                  />
                  <label className="profile-check-line">
                    <input
                      type="checkbox"
                      checked={strip}
                      onChange={(event) => setStrip(event.target.checked)}
                    />
                    剥离本机工作目录（cwd）
                  </label>
                  <TextArea label="JSON 预览" value={exportJson} rows={10} isReadOnly />
                  {notice && <p role="status">{notice}</p>}
                </>
              ) : (
                <>
                  <div
                    className="profile-drop"
                    role="region"
                    aria-label="JSON 文件拖放区"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      void load(event.dataTransfer.files[0]);
                    }}
                  >
                    <p>将 JSON 文件拖到这里，或从本机选择。</p>
                    <input
                      ref={inputFile}
                      type="file"
                      accept=".json,application/json"
                      hidden
                      onChange={(event) => void load(event.target.files?.[0])}
                    />
                    <Button
                      label="选择 JSON 文件"
                      variant="ghost"
                      className="profile-control"
                      isDisabled={busy}
                      onClick={() => inputFile.current?.click()}
                    />
                  </div>
                  <TextArea
                    label="粘贴 JSON"
                    value={input}
                    rows={4}
                    isDisabled={busy}
                    onChange={(value) => {
                      setInput(value);
                      setStrategy({});
                      setProblem("");
                    }}
                  />
                  {(problem || parse.error || duplicateOverwrite || error) && (
                    <p role="alert" className="error-text">
                      {problem ||
                        parse.error ||
                        (duplicateOverwrite ? "一批导入中，每个已有模板只能覆盖一次。" : error)}
                    </p>
                  )}
                  {imported.length > 0 && (
                    <div className="profile-dialog-flow">
                      <p className="muted">
                        {imported.length} 项已校验 · {plan.length} 项待写入
                      </p>
                      {imported.map((row, index) => {
                        const collision = existing.get(nameKey(row.name));
                        const modelMissing =
                          row.values.model && availability[row.values.model] === false;
                        const unpublished = publishedPlugins
                          ? (row.values.plugins?.filter((id) => !publishedPlugins.has(id)) ?? [])
                          : [];
                        return (
                          <div className="profile-review-row" key={`${index}-${row.name}`}>
                            <div className="profile-section-heading">
                              <h3>{row.name}</h3>
                              {collision && (
                                <span className="profile-mark" data-tone="warning">
                                  同名 · v{collision.revision}
                                </span>
                              )}
                            </div>
                            <p className="profile-mono">{row.values.model || "主机默认模型"}</p>
                            {modelMissing && (
                              <p className="profile-mark" data-tone="warning">
                                当前模型不可用，导入后保留所选模型。
                              </p>
                            )}
                            {unpublished.length > 0 && (
                              <p className="profile-mark" data-tone="warning">
                                主机插件目录未提供 {unpublished.join("、")}，导入后保留选择。
                              </p>
                            )}
                            {!!row.values.plugins?.length && (
                              <p className="muted">插件实际生效由目标对话校验。</p>
                            )}
                            {collision && (
                              <Selector
                                label={`处理 ${row.name}`}
                                value={strategy[index] ?? "copy"}
                                isDisabled={busy}
                                options={[
                                  { value: "copy", label: "另存为副本" },
                                  {
                                    value: "overwrite",
                                    label: `覆盖更新至 v${collision.revision + 1}`,
                                  },
                                  { value: "skip", label: "跳过" },
                                ]}
                                controlClassName="profile-control"
                                presentation="adaptive"
                                onChange={(value) =>
                                  setStrategy((current) => ({
                                    ...current,
                                    [index]: value as "copy" | "overwrite" | "skip",
                                  }))
                                }
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <div className="profile-actions">
              <Button
                label="关闭"
                variant="ghost"
                className="profile-control"
                isDisabled={busy}
                onClick={close}
              />
              {operation === "export" ? (
                <>
                  <Button
                    label="复制 JSON"
                    variant="ghost"
                    className="profile-control"
                    isDisabled={!exporting.length}
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(exportJson)
                        .then(() => setNotice("JSON 已复制。"))
                        .catch(() => setNotice("复制失败，可从预览中选择文本。"));
                    }}
                  />
                  <Button
                    label="下载 JSON"
                    className="profile-control"
                    isDisabled={!exporting.length}
                    onClick={download}
                  />
                </>
              ) : (
                <Button
                  label="确认导入"
                  className="profile-control"
                  isDisabled={!plan.length || busy || duplicateOverwrite}
                  onClick={() => void submit()}
                />
              )}
            </div>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
