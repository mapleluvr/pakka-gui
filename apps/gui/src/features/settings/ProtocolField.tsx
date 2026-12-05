import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";

const protocolNames = new Map<string, string>([
  ["openai-completions", "OpenAI Chat Completions"],
  ["openai-responses", "OpenAI Responses"],
  ["azure-openai-responses", "Azure OpenAI Responses"],
  ["openai-codex-responses", "OpenAI Codex Responses"],
  ["anthropic-messages", "Anthropic Messages"],
  ["google-generative-ai", "Google Generative AI"],
  ["google-vertex", "Google Vertex"],
  ["bedrock-converse-stream", "Amazon Bedrock Converse Stream"],
  ["mistral-conversations", "Mistral Conversations"],
  ["pi-messages", "Pi Messages"],
]);
export function protocolLabel(id: string) {
  const name = protocolNames.get(id);
  return name ? `${name} (${id})` : id;
}
export function ProtocolField({
  label,
  value,
  onChange,
  apis,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  apis: string[];
  disabled?: boolean;
}) {
  const choices = [...new Set([...protocolNames.keys(), ...apis, ...(value ? [value] : [])])];
  return (
    <div className="protocol-field">
      <Selector
        label={label}
        isLabelHidden
        value={value}
        isDisabled={disabled}
        onChange={onChange}
        options={[
          { value: "", label: "继承 / 未指定" },
          ...choices.map((id) => ({ value: id, label: protocolLabel(id) })),
        ]}
        presentation="adaptive"
      />
      <details>
        <summary>其他 API ID</summary>
        <TextInput
          label={label + " ID"}
          isLabelHidden
          value={value}
          isDisabled={disabled}
          onChange={(text) => onChange(text.trim())}
        />
      </details>
    </div>
  );
}

export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const compatibility: Record<string, Record<string, readonly string[] | true>> = {
  "openai-completions": {
    supportsStore: true,
    supportsDeveloperRole: true,
    supportsStrictMode: true,
    maxTokensField: ["max_tokens", "max_completion_tokens"],
    thinkingFormat: [
      "openai",
      "openrouter",
      "deepseek",
      "together",
      "baseten",
      "zai",
      "qwen",
      "chat-template",
      "qwen-chat-template",
      "string-thinking",
      "ant-ling",
    ],
  },
  "openai-responses": {
    supportsAdditionalTools: true,
    supportsMaxOutputTokens: true,
    supportsDeveloperRole: true,
    supportsStrictMode: true,
  },
  "azure-openai-responses": {
    supportsAdditionalTools: true,
    supportsToolSearch: true,
    supportsStrictMode: true,
  },
  "anthropic-messages": {
    supportsTemperature: true,
    supportsEagerToolInputStreaming: true,
    supportsStrictTools: true,
  },
  "mistral-conversations": { supportsMidConvoSystemMessages: true },
  "bedrock-converse-stream": { supportsStrictMode: true },
};
export const compatFor = (api: string) =>
  Object.hasOwn(compatibility, api) ? compatibility[api]! : {};
export const usesSampling = (api: string) =>
  ["openai-completions", "openai-responses", "azure-openai-responses"].includes(api);
