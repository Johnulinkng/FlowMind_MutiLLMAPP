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
    id: "legal-supervisor",
    label: "Legal Supervisor",
    provider: "Google",
    litellmModel: "legal-supervisor",
    description: "Strongest reasoning model used for planning, decomposition, and high-level synthesis.",
    supportsImage: false,
    supportsSearch: true,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.2,
      maxTokens: 8192,
      searchTool: { googleSearch: {} }
    }
  },
  {
    id: "legal-research",
    label: "Legal Research",
    provider: "Google",
    litellmModel: "legal-research",
    description: "Fast model with search or tool support for retrieval-guided reasoning.",
    supportsImage: false,
    supportsSearch: true,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.1,
      maxTokens: 8192
    }
  },
  {
    id: "legal-drafting",
    label: "Legal Drafting",
    provider: "Google",
    litellmModel: "legal-drafting",
    description: "Legal fine-tuned model for structured drafting and style alignment.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.3,
      maxTokens: 16384
    }
  },
  {
    id: "legal-review",
    label: "Legal Review",
    provider: "Google",
    litellmModel: "legal-review",
    description: "Accuracy-focused review model for consistency and citation checking.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.0,
      maxTokens: 8192
    }
  },
  {
    id: "legal-vision",
    label: "Legal Vision",
    provider: "Google",
    litellmModel: "legal-vision",
    description: "Multimodal model for images, scans, screenshots, or evidence attachments.",
    supportsImage: true,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.1,
      maxTokens: 4096
    }
  },
  {
    id: "legal-embedding",
    label: "Legal Embedding",
    provider: "AliCloud",
    litellmModel: "dashscope/text-embedding-v3",
    description: "Embedding model for laws, cases, and patent documents.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/embeddings",
      requestMode: "responses",
      maxTokens: 0
    }
  },
  {
    id: "internlm-law-7b",
    label: "InternLM-Law (7B)",
    provider: "HuggingFace",
    litellmModel: "internlm-law-7b",
    description:
      "Legal small model for formatting alignment and legal-language polishing. Strategy-decoupled by default.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.2,
      maxTokens: 8192
    }
  },
  {
    id: "unilaw-r1-7b",
    label: "Unilaw-R1 (7B)",
    provider: "HuggingFace",
    litellmModel: "unilaw-r1-7b",
    description:
      "Legal small model for coherent dispute narrative refinement. Strategy-decoupled by default.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.2,
      maxTokens: 8192
    }
  },
  {
    id: "qwen-hf-7b",
    label: "Qwen HF (7B Instruct)",
    provider: "HuggingFace",
    litellmModel: "qwen-hf-7b",
    description: "HF Router chat-compatible baseline small model for integration verification.",
    supportsImage: false,
    supportsSearch: false,
    gateway: {
      endpoint: "/v1/chat/completions",
      requestMode: "chat",
      temperature: 0.2,
      maxTokens: 8192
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
