import type { ChatRequest, ChatResponse, ChatUsage, ModelHealthStatus } from "@flowmind/contracts";
import { BadRequestException, Injectable } from "@nestjs/common";
import * as crypto from "node:crypto";

import { env } from "../../common/env";
import { findModelById, internalModelCatalog, type InternalModelCatalogEntry } from "../catalog/model-catalog";
import { StoreService } from "../storage/store.service";

@Injectable()
export class GatewayService {
  constructor(private readonly store: StoreService) { }

  getModelStatusesPlaceholder(label: string, error = ""): Record<string, ModelHealthStatus> {
    return Object.fromEntries(
      internalModelCatalog.map((model) => [
        model.id,
        {
          ok: null,
          label,
          error
        }
      ])
    );
  }

  async checkGatewayHealth() {
    if (!env.LITELLM_PROXY_BASE_URL || !env.LITELLM_MASTER_KEY) {
      return {
        ok: false,
        status: 200,
        payload: null,
        error: "LiteLLM is not configured.",
        detail: "LiteLLM is not configured.",
        modelStatuses: this.getModelStatusesPlaceholder("Unconfigured", "LiteLLM is not configured.")
      };
    }

    const baseUrl = trimTrailingSlash(env.LITELLM_PROXY_BASE_URL);
    const headers = {
      Authorization: `Bearer ${env.LITELLM_MASTER_KEY}`
    };

    try {
      const response = await fetch(`${baseUrl}/health`, {
        headers,
        signal: AbortSignal.timeout(10000)
      });

      const raw = await response.text();
      const payload = safeJson(raw);

      return {
        ok: response.ok,
        status: response.status,
        payload,
        error: response.ok ? "" : extractErrorMessage(payload, raw),
        detail: response.ok ? "LiteLLM gateway is responding." : extractErrorMessage(payload, raw),
        modelStatuses: buildModelStatuses(payload)
      };
    } catch (error) {
      const liveness = await checkLiteLlmLiveness(baseUrl, headers);
      if (liveness.ok) {
        return {
          ok: true,
          status: liveness.status,
          payload: null,
          error: "",
          detail: "LiteLLM proxy is reachable, but model health probing is slow. Model statuses are temporarily unknown.",
          modelStatuses: this.getModelStatusesPlaceholder(
            "Unknown",
            "Model health probing timed out; retry shortly."
          )
        };
      }

      return {
        ok: false,
        status: liveness.status || 502,
        payload: null,
        error: liveness.error || (error instanceof Error ? error.message : "LiteLLM gateway is unavailable."),
        detail: liveness.error || (error instanceof Error ? error.message : "LiteLLM gateway is unavailable."),
        modelStatuses: buildOfflineStatuses()
      };
    }
  }

  async dispatchChat(user: { id: string; displayName: string }, input: ChatRequest): Promise<ChatResponse> {
    if (!env.LITELLM_PROXY_BASE_URL || !env.LITELLM_MASTER_KEY) {
      throw new BadRequestException("LiteLLM is not configured.");
    }

    const model = findModelById(String(input.model || ""));
    if (!model) {
      throw new BadRequestException("Unknown model id.");
    }

    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    const imageDataUrl = typeof input.imageDataUrl === "string" ? input.imageDataUrl : "";
    const imageDetail = typeof input.imageDetail === "string" ? input.imageDetail : "auto";
    const useWebSearch = input.useWebSearch === true;

    if (!prompt && !imageDataUrl) {
      throw new BadRequestException("Prompt or image input is required.");
    }

    if (imageDataUrl && !model.supportsImage) {
      throw new BadRequestException(`${model.label} does not support image input.`);
    }

    if (useWebSearch && !model.supportsSearch) {
      throw new BadRequestException(`${model.label} does not support web search.`);
    }

    const startedAt = Date.now();
    const request = buildGatewayRequest(model, {
      prompt,
      imageDataUrl,
      imageDetail,
      useWebSearch
    });

    const response = await fetch(`${trimTrailingSlash(env.LITELLM_PROXY_BASE_URL)}${request.endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.LITELLM_MASTER_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(request.body)
    });

    const raw = await response.text();
    const json = safeJson(raw);
    const durationMs = Date.now() - startedAt;
    const usage = normalizeUsage(json);
    const baseError = response.ok ? "" : extractErrorMessage(json, raw);
    const error = baseError ? `[Model: ${model.id} | Status: ${response.status}] ${baseError}` : "";
    const responseCost = Number(response.headers.get("x-litellm-response-cost") || 0) || 0;

    await this.store.appendUsage({
      id: createId("usage"),
      userId: user.id,
      userLabel: user.displayName,
      modelId: model.id,
      provider: model.provider,
      createdAt: new Date().toISOString(),
      success: response.ok,
      durationMs,
      useWebSearch,
      hasImage: Boolean(imageDataUrl),
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      responseCost,
      promptPreview: buildPromptPreview(prompt, Boolean(imageDataUrl)),
      error
    });

    if (!response.ok) {
      return {
        ok: false,
        error,
        durationMs,
        responseCost,
        raw: json || raw
      };
    }

    return {
      ok: true,
      model: model.label,
      provider: model.provider,
      durationMs,
      usage,
      responseCost,
      text: extractAssistantText(json),
      raw: json
    };
  }
}

function buildGatewayRequest(
  model: InternalModelCatalogEntry,
  input: {
    prompt: string;
    imageDataUrl: string;
    imageDetail: string;
    useWebSearch: boolean;
  }
) {
  if (model.gateway.requestMode === "responses") {
    return {
      endpoint: model.gateway.endpoint,
      body: {
        model: model.id,
        input: buildResponsesInput(input.prompt, input.imageDataUrl, input.imageDetail),
        max_output_tokens: model.gateway.maxOutputTokens || 4000,
        ...(input.useWebSearch && model.gateway.searchTool ? { tools: [model.gateway.searchTool] } : {})
      }
    };
  }

  return {
    endpoint: model.gateway.endpoint,
    body: {
      model: model.id,
      messages: buildChatMessages(input.prompt, input.imageDataUrl, input.imageDetail),
      temperature: model.gateway.temperature ?? 0.35,
      max_tokens: model.gateway.maxTokens || 4000,
      ...(input.useWebSearch && model.gateway.searchTool ? { tools: [model.gateway.searchTool] } : {})
    }
  };
}

function buildChatMessages(prompt: string, imageDataUrl: string, imageDetail: string) {
  if (!imageDataUrl) {
    return [{ role: "user", content: prompt }];
  }

  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: prompt || "Please analyze this image."
        },
        {
          type: "image_url",
          image_url: {
            url: imageDataUrl,
            detail: imageDetail || "auto"
          }
        }
      ]
    }
  ];
}

function buildResponsesInput(prompt: string, imageDataUrl: string, imageDetail: string) {
  if (!imageDataUrl) {
    return prompt;
  }

  return [
    {
      role: "user",
      content: [
        {
          type: "input_text",
          text: prompt || "Please analyze this image."
        },
        {
          type: "input_image",
          image_url: imageDataUrl,
          detail: imageDetail || "auto"
        }
      ]
    }
  ];
}

function normalizeUsage(payload: any): ChatUsage {
  const usage = payload?.usage || {};
  const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokens ?? 0);
  const completionTokens = Number(
    usage.completion_tokens ?? usage.output_tokens ?? usage.completionTokens ?? 0
  );
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? promptTokens + completionTokens);

  return {
    promptTokens,
    completionTokens,
    totalTokens
  };
}

function extractAssistantText(payload: any) {
  if (!payload || typeof payload !== "object") {
    return "";
  }

  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const message = payload.choices?.[0]?.message;
  if (typeof message?.content === "string") {
    return message.content.trim();
  }

  if (Array.isArray(message?.content)) {
    const parts = message.content
      .map((part: any) => {
        if (typeof part === "string") {
          return part;
        }

        if (typeof part?.text === "string") {
          return part.text;
        }

        if (typeof part?.content === "string") {
          return part.content;
        }

        return "";
      })
      .filter(Boolean);

    if (parts.length > 0) {
      return parts.join("\n");
    }
  }

  if (Array.isArray(payload.output)) {
    const parts: string[] = [];

    for (const item of payload.output) {
      if (typeof item?.content === "string") {
        parts.push(item.content);
      } else if (Array.isArray(item?.content)) {
        for (const part of item.content) {
          if (typeof part?.text === "string") {
            parts.push(part.text);
          }
        }
      }
    }

    return parts.join("\n").trim();
  }

  return "";
}

function buildPromptPreview(prompt: string, hasImage: boolean) {
  if (prompt) {
    return String(prompt).slice(0, 160);
  }

  return hasImage ? "[image-only request]" : "";
}

function extractErrorMessage(json: any, raw: string) {
  if (json?.error?.message) {
    return json.error.message;
  }

  if (json?.detail?.error) {
    return json.detail.error;
  }

  if (typeof json?.message === "string") {
    return json.message;
  }

  if (typeof raw === "string" && raw.trim()) {
    return raw.trim();
  }

  return "Gateway request failed.";
}

function buildModelStatuses(payload: any): Record<string, ModelHealthStatus> {
  const statuses: Record<string, ModelHealthStatus> = Object.fromEntries(
    internalModelCatalog.map((model) => [
      model.id,
      {
        ok: null,
        label: "Unknown",
        error: ""
      }
    ])
  );

  for (const endpoint of payload?.healthy_endpoints || []) {
    const model = internalModelCatalog.find((item) => item.litellmModel === endpoint.model);
    if (model) {
      statuses[model.id] = {
        ok: true,
        label: "Healthy",
        error: ""
      };
    }
  }

  for (const endpoint of payload?.unhealthy_endpoints || []) {
    const model = internalModelCatalog.find((item) => item.litellmModel === endpoint.model);
    if (!model) {
      continue;
    }

    if (isFalseNegativeHealthError(endpoint.error)) {
      statuses[model.id] = {
        ok: true,
        label: "Healthy",
        error: ""
      };
      continue;
    }

    statuses[model.id] = {
      ok: false,
      label: "Degraded",
      error: endpoint.error || ""
    };
  }

  return statuses;
}

function buildOfflineStatuses(): Record<string, ModelHealthStatus> {
  return Object.fromEntries(
    internalModelCatalog.map((model) => [
      model.id,
      {
        ok: false,
        label: "Offline",
        error: "LiteLLM gateway is unreachable."
      }
    ])
  );
}

function isFalseNegativeHealthError(error: unknown) {
  return String(error || "").includes("max_tokens or model output limit was reached");
}

async function checkLiteLlmLiveness(baseUrl: string, headers: Record<string, string>) {
  try {
    const response = await fetch(`${baseUrl}/`, {
      headers,
      signal: AbortSignal.timeout(3000)
    });

    const raw = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      error: response.ok ? "" : extractErrorMessage(safeJson(raw), raw)
    };
  } catch (error) {
    return {
      ok: false,
      status: 502,
      error: error instanceof Error ? error.message : "LiteLLM gateway is unavailable."
    };
  }
}

function safeJson(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}
