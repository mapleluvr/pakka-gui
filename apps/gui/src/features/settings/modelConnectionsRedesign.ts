import type { ModelConfigurationView, ModelConfigurationEdit } from "@pakka/protocol/webui";
import { compatFor, LEVELS, usesSampling } from "./ProtocolField.js";
import { publicEdit, record, type Json, type Path } from "./modelFields.js";
export const modelCategories = [
  { id: "general", label: "常规与端点" },
  { id: "capability", label: "能力与限制" },
  { id: "thinking", label: "Thinking" },
  { id: "cost", label: "成本" },
  { id: "compat", label: "兼容性" },
  { id: "sampling", label: "请求参数" },
  { id: "native", label: "原生参数" },
  { id: "reference", label: "参考元数据" },
] as const;
export const providerCategories = [
  { id: "general", label: "常规连接" },
  { id: "auth", label: "认证与宿主边界" },
  { id: "compat", label: "提供商兼容性" },
  { id: "native", label: "原生参数" },
] as const;
export type FieldCategory = (typeof modelCategories)[number]["id"] | "auth";
export type FieldIndexEntry = {
  id: string;
  path: Path;
  label: string;
  category: FieldCategory;
  categoryLabel: string;
};
export const fieldId = (path: Path) => JSON.stringify(path);
export function categoryFor(path: Path): FieldCategory {
  const key = path[0];
  if (["reasoning", "input", "contextWindow", "maxTokens"].includes(String(key)))
    return "capability";
  if (["thinkingLevelMap", "samplingParamsByThinkingLevel"].includes(String(key)))
    return "thinking";
  if (key === "cost") return "cost";
  if (key === "compat") return "compat";
  if (key === "samplingParams") return "sampling";
  if (["id", "name", "api", "baseUrl"].includes(String(key))) return "general";
  if (key === "reference") return "reference";
  return "native";
}
export function modelFieldIndex(
  api: string,
  model: boolean,
  options: { override?: boolean; nonChat?: boolean; data?: Record<string, Json> } = {},
): FieldIndexEntry[] {
  const data = options.data ?? {};
  const samplingKeys = (value: Json | undefined) => [
    ...new Set([
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "seed",
      ...Object.keys(record(value)),
    ]),
  ];
  const rows: [Path, string, FieldCategory?][] = [
    [["id"], model ? "Model ID" : "提供商 ID", "general"],
    [["name"], "显示名称"],
    [["api"], "API 协议"],
    [["baseUrl"], "端点 Base URL"],
    [["apiKey"], "API 密钥", model ? "general" : "auth"],
    [["headers"], "请求头", model ? "general" : "auth"],
    ...Object.keys(compatFor(api)).map((k) => [["compat", k], k] as [Path, string]),
    [["native"], "原生参数", "native"],
  ];
  if (model)
    rows.push(
      [["reasoning"], "支持 Thinking"],
      [["input"], "输入能力"],
      [["contextWindow"], "上下文窗口"],
      [["maxTokens"], "最大输出 token"],
      ...LEVELS.map(
        (level) => [["thinkingLevelMap", level], `Thinking ${level}`] as [Path, string],
      ),
      ...(usesSampling(api) || data.samplingParamsByThinkingLevel !== undefined
        ? [
            [["samplingParamsByThinkingLevel"], "按 Thinking 级别采样"] as [Path, string],
            ...LEVELS.flatMap((level) =>
              samplingKeys(record(data.samplingParamsByThinkingLevel)[level]).map(
                (key) =>
                  [["samplingParamsByThinkingLevel", level, key], `${level} ${key}`] as [
                    Path,
                    string,
                  ],
              ),
            ),
          ]
        : []),
      ...["input", "output", "cacheRead", "cacheWrite"].map(
        (k, i) =>
          [["cost", k], ["输入成本", "输出成本", "缓存读取成本", "缓存写入成本"][i]!] as [
            Path,
            string,
          ],
      ),
      ...(usesSampling(api) || data.samplingParams !== undefined
        ? samplingKeys(data.samplingParams).map((k) => [["samplingParams", k], k] as [Path, string])
        : []),
      [["reference"], "查找模型参考元数据", "reference"],
    );
  return rows
    .filter(
      ([path]) =>
        !(options.override && ["api", "baseUrl", "apiKey", "headers"].includes(String(path[0]))) &&
        !(
          options.nonChat &&
          ["reasoning", "input", "contextWindow", "maxTokens"].includes(String(path[0]))
        ),
    )
    .map(([path, label, group]) => {
      const category = group ?? categoryFor(path);
      const categories = model ? modelCategories : providerCategories;
      const categoryLabel = categories.find((c) => c.id === category)?.label ?? category;
      return { id: fieldId(path), path, label, category, categoryLabel };
    });
}
export function searchModelFields(fields: FieldIndexEntry[], query: string) {
  const words = query.toLowerCase().trim().split(/\s+/u);
  return fields.filter((f) =>
    words.every((word) =>
      `${f.label} ${f.path.join(".")} ${f.categoryLabel}`.toLowerCase().includes(word),
    ),
  );
}
export function effectiveThinkingMap(options: {
  data: Record<string, Json>;
  readBase?: Json;
  catalogParameters?: Record<string, Json>;
  override: boolean;
}): Record<string, Json> {
  const local = record(options.data.thinkingLevelMap);
  const saved = record(record(options.readBase).thinkingLevelMap);
  const catalog = options.override ? record(options.catalogParameters?.thinkingLevelMap) : {};
  const merged: Record<string, Json> = {};
  for (const key of new Set([...Object.keys(catalog), ...Object.keys(local)])) {
    if (Object.hasOwn(local, key) && local[key] !== undefined) {
      merged[key] = local[key];
    } else if (
      options.override &&
      !Object.hasOwn(saved, key) &&
      Object.hasOwn(catalog, key) &&
      catalog[key] !== undefined
    ) {
      merged[key] = catalog[key];
    }
  }
  return merged;
}
export function hasThinkingConflict(effective: Record<string, Json>) {
  return (
    effective.reasoning === false && Object.keys(record(effective.thinkingLevelMap)).length > 0
  );
}
export function buildBatchDiscoveryEdits(
  view: ModelConfigurationView,
  provider: string,
  selected: readonly string[],
  flags: { builtin?: boolean; hasDraft?: boolean; hasPending?: boolean },
): ModelConfigurationEdit[] {
  if (flags.builtin !== false) throw Error("仅已确认的自定义提供商可批量添加定义。");
  if (flags.hasDraft || flags.hasPending) throw Error("请先处理草稿或待核对请求。");
  const providers = record(view.document.providers);
  if (!Object.hasOwn(providers, provider)) throw Error("提供商不存在。");
  const config = record(providers[provider]);
  if (typeof config.api !== "string" || !config.api.trim()) throw Error("请先配置默认 API 协议。");
  if (config.models !== undefined && !Array.isArray(config.models))
    throw Error("模型列表类型不符。");
  const models = Array.isArray(config.models) ? config.models : [];
  const existing = new Set([
    ...models.map((v) => record(v).id),
    ...Object.keys(record(config.modelOverrides)),
  ]);
  const ids = [...new Set(selected)].filter((id) => !existing.has(id));
  if (ids.length > 64) throw Error("单次最多合并 64 项，请先选前 64 项。");
  return ids.map((id, i) => {
    if (typeof id !== "string" || !id.trim() || id !== id.trim()) throw Error("模型 ID 无效。");
    const edit = { path: ["providers", provider, "models", models.length + i], value: { id } };
    publicEdit(view, edit);
    return edit;
  });
}
