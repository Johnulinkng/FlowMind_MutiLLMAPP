import type { LlmModel } from "@flowmind/contracts";

export type GatewayRequestMode = "responses" | "chat";

export interface InternalModelCatalogEntry extends LlmModel {
  litellmModel: string;
  gateway: {
    endpoint: string;
    requestMode: GatewayRequestMode;
    temperature?: number;
    maxTokens?: number;
    maxOutputTokens?: number;
    searchTool?: Record<string, unknown>;
  };
}

export const internalModelCatalog: InternalModelCatalogEntry[] = [
  {
    id: "openai-studio",
    label: "GPT-5.4",
    provider: "OpenAI",
    litellmModel: "openai/gpt-5.4",
    description: "Flagship reasoning and multimodal model for complex workflows.",
    supportsImage: true,
    supportsSearch: true,
    gateway: {
      endpoint: "/v1/responses",
      requestMode: "responses",
      maxOutputTokens: 900,
      searchTool: {
        type: "web_search_preview",
        search_context_size: "medium"
      }
    }
  },
  {
    id: "gemini-vision",
    label: "Gemini 3.1 Flash",
    provider: "Google",
    litellmModel: "gemini/gemini-3.1-flash-image-preview",
    description: "Lower-latency multimodal model for quick interactions and visual tasks.",
    supportsImage: true,
    supportsSearch: true,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.35,
      maxTokens: 900,
      searchTool: {
        googleSearch: {}
      }
    }
  },
  {
    id: "deepseek-chat",
    label: "DeepSeek-V3.2",
    provider: "DeepSeek",
    litellmModel: "deepseek/deepseek-chat",
    description: "Stable text and code baseline for cost-sensitive workloads.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.35,
      maxTokens: 900
    }
  }
];

export const publicModelCatalog: LlmModel[] = internalModelCatalog.map(
  ({ id, label, provider, description, supportsImage, supportsSearch }) => ({
    id,
    label,
    provider,
    description,
    supportsImage,
    supportsSearch
  })
);

export function findModelById(id: string) {
  return internalModelCatalog.find((item) => item.id === id) ?? null;
}
