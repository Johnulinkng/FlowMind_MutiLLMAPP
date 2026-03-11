const { safeJson } = require("./utils");

async function checkGatewayHealth({ baseUrl, masterKey, models }) {
  try {
    const response = await fetch(`${baseUrl}/health`, {
      headers: {
        Authorization: `Bearer ${masterKey}`
      }
    });

    const raw = await response.text();
    const payload = safeJson(raw);
    return {
      ok: response.ok,
      status: response.status,
      payload,
      modelStatuses: buildModelStatuses(models, payload)
    };
  } catch (error) {
    return {
      ok: false,
      status: 502,
      payload: null,
      modelStatuses: buildOfflineStatuses(models),
      error: error instanceof Error ? error.message : "Gateway unavailable"
    };
  }
}

async function dispatchGatewayRequest({
  baseUrl,
  masterKey,
  model,
  prompt,
  imageDataUrl,
  imageDetail,
  useWebSearch
}) {
  const request = buildRequest(model, {
    prompt,
    imageDataUrl,
    imageDetail,
    useWebSearch
  });

  const response = await fetch(`${baseUrl}${request.endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${masterKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(request.body)
  });

  const raw = await response.text();
  const json = safeJson(raw);
  return {
    ok: response.ok,
    status: response.status,
    raw,
    json,
    responseCost: Number(response.headers.get("x-litellm-response-cost") || 0) || 0
  };
}

function buildRequest(model, input) {
  const gateway = model.gateway || {};
  if (gateway.requestMode === "responses") {
    return {
      endpoint: gateway.endpoint,
      body: buildResponsesBody(model, gateway, input)
    };
  }

  return {
    endpoint: gateway.endpoint,
    body: buildChatBody(model, gateway, input)
  };
}

function buildResponsesBody(model, gateway, { prompt, imageDataUrl, imageDetail, useWebSearch }) {
  const body = {
    model: model.id,
    input: buildResponsesInput(prompt, imageDataUrl, imageDetail),
    max_output_tokens: gateway.maxOutputTokens || 900
  };

  if (gateway.temperature !== undefined) {
    body.temperature = gateway.temperature;
  }

  if (useWebSearch && gateway.searchTool) {
    body.tools = [gateway.searchTool];
  }

  return body;
}

function buildChatBody(model, gateway, { prompt, imageDataUrl, imageDetail, useWebSearch }) {
  const body = {
    model: model.id,
    messages: buildChatMessages(prompt, imageDataUrl, imageDetail),
    temperature: gateway.temperature ?? 0.35,
    max_tokens: gateway.maxTokens || 900
  };

  if (useWebSearch && gateway.searchTool) {
    body.tools = [gateway.searchTool];
  }

  return body;
}

function buildChatMessages(prompt, imageDataUrl, imageDetail) {
  if (!imageDataUrl) {
    return [
      {
        role: "user",
        content: prompt
      }
    ];
  }

  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: prompt || "请分析这张图片。"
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

function buildResponsesInput(prompt, imageDataUrl, imageDetail) {
  if (!imageDataUrl) {
    return prompt;
  }

  return [
    {
      role: "user",
      content: [
        {
          type: "input_text",
          text: prompt || "请分析这张图片。"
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

function normalizeUsage(payload) {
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

function extractAssistantText(payload) {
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
      .map((part) => {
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
    const parts = [];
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

function extractErrorMessage(json, raw) {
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
  return "Gateway request failed";
}

function buildPromptPreview(prompt, hasImage) {
  if (prompt) {
    return String(prompt).slice(0, 160);
  }
  return hasImage ? "[仅图片请求]" : "";
}

function buildModelStatuses(models, payload) {
  const statuses = {};
  for (const model of models) {
    statuses[model.id] = {
      ok: null,
      label: "待检测",
      error: ""
    };
  }

  for (const endpoint of payload?.healthy_endpoints || []) {
    const model = models.find((item) => item.litellmModel === endpoint.model);
    if (model) {
      statuses[model.id] = {
        ok: true,
        label: "可用",
        error: ""
      };
    }
  }

  for (const endpoint of payload?.unhealthy_endpoints || []) {
    const model = models.find((item) => item.litellmModel === endpoint.model);
    if (model) {
      if (isFalseNegativeHealthError(endpoint.error)) {
        statuses[model.id] = {
          ok: true,
          label: "可用",
          error: ""
        };
        continue;
      }

      statuses[model.id] = {
        ok: false,
        label: "异常",
        error: endpoint.error || ""
      };
    }
  }

  return statuses;
}

function isFalseNegativeHealthError(error) {
  const value = String(error || "");
  return value.includes("max_tokens or model output limit was reached");
}

function buildOfflineStatuses(models) {
  const statuses = {};
  for (const model of models) {
    statuses[model.id] = {
      ok: false,
      label: "离线",
      error: "LiteLLM gateway unreachable"
    };
  }
  return statuses;
}

module.exports = {
  buildPromptPreview,
  checkGatewayHealth,
  dispatchGatewayRequest,
  extractAssistantText,
  extractErrorMessage,
  normalizeUsage
};
