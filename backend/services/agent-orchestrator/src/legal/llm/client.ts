import { Agent, setGlobalDispatcher } from "undici";

const globalDispatcher = new Agent({
    headersTimeout: 600_000,
    bodyTimeout: 600_000,
});
setGlobalDispatcher(globalDispatcher);

/**
 * LLM Client - wraps the LiteLLM proxy for OpenAI-compatible chat completions.
 * All agent calls go through this client so we have a single audit point.
 */

const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";
const FALLBACK_MODELS = (process.env.LLM_FALLBACK_MODELS || "openai/gpt-5.4,gemini/gemini-3.1-pro-preview")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);

export interface LLMMessage {
    role: "system" | "user" | "assistant" | "tool";
    content: string | any[] | null;
    tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
        thoughtSignature?: string;
    }[];
    tool_call_id?: string;
    name?: string;
    /** Anthropic prompt caching hint — LiteLLM passes this through to Claude */
    cache_control?: { type: string };
}

export interface LLMTool {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: { type: "object"; properties: Record<string, any>; required: string[] };
    };
}

export interface LLMResponse {
    id: string;
    model?: string;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
        completion_tokens_details?: {
            reasoning_tokens?: number;
        };
    };
    _flowmind?: {
        requestedModel: string;
        resolvedModel: string;
        provider: string;
        responseCost: number;
    };
    choices: {
        message: LLMMessage;
        finish_reason: "stop" | "tool_calls" | "length" | "content_filter";
    }[];
}

export type LLMResponseFormat =
    | { type: "json_object" }
    | { type: "json_schema"; json_schema: Record<string, any> };

export interface LLMCallOptions {
    geminiFileRefs?: any[];
    responseFormat?: LLMResponseFormat;
    thinking?: "enabled" | "disabled";
}

export class LLMProviderError extends Error {
    readonly code: string;
    readonly model: string;
    readonly provider: string;
    readonly statusCode?: number;
    readonly retryable: boolean;

    constructor(input: {
        code: string;
        message: string;
        model: string;
        provider: string;
        statusCode?: number;
        retryable: boolean;
    }) {
        super(input.message);
        this.name = "LLMProviderError";
        this.code = input.code;
        this.model = input.model;
        this.provider = input.provider;
        this.statusCode = input.statusCode;
        this.retryable = input.retryable;
    }
}

export function isNonRetryableLLMError(error: unknown): boolean {
    return error instanceof LLMProviderError && error.retryable === false;
}

function providerForUrl(url: string): string {
    return url.includes("api.deepseek.com") ? "deepseek" : "litellm";
}

function normalizeModelAlias(model: string): string {
    return model === "ds-v4-flash" ? "deepseek-v4-flash" : model;
}

function nextFallbackModel(currentModel: string, fallbackAttempts: number): { model: string; nextAttempt: number } | null {
    const currentAlias = normalizeModelAlias(currentModel);
    for (let index = fallbackAttempts; index < FALLBACK_MODELS.length; index += 1) {
        const candidate = FALLBACK_MODELS[index]!;
        if (normalizeModelAlias(candidate) === currentAlias) continue;
        return { model: candidate, nextAttempt: index + 1 };
    }
    return null;
}

function classifyHttpFailure(statusCode: number, rawBody: string) {
    const body = rawBody.toLocaleLowerCase();
    const quotaFailure = statusCode !== 429 && (
        statusCode === 402
        || body.includes("insufficient")
        || body.includes("balance")
        || body.includes("quota")
        || body.includes("预扣费")
        || body.includes("额度")
        || body.includes("余额")
    );
    const retryable = !quotaFailure && (
        statusCode === 408
        || statusCode === 409
        || statusCode === 425
        || statusCode === 429
        || statusCode >= 500
    );
    const code = quotaFailure
        ? "LLM_PROVIDER_QUOTA_EXHAUSTED"
        : statusCode === 429
            ? "LLM_PROVIDER_RATE_LIMITED"
            : "LLM_PROVIDER_HTTP_ERROR";
    return { quotaFailure, retryable, code };
}

function logHttpFailure(input: {
    model: string;
    provider: string;
    statusCode: number;
    fallbackAttempt: number;
    retryable: boolean;
    quotaFailure: boolean;
    rawBody: string;
}) {
    const bodyPreview = input.rawBody.replace(/\s+/g, " ").trim().slice(0, 800);
    console.error(
        `[LLM] request_failed provider=${input.provider} model=${input.model} status=${input.statusCode} `
        + `fallbackAttempt=${input.fallbackAttempt} retryable=${input.retryable} quotaFailure=${input.quotaFailure}`
        + (bodyPreview ? ` body=${JSON.stringify(bodyPreview)}` : "")
    );
}

function buildHttpError(model: string, provider: string, statusCode: number, rawBody: string): LLMProviderError {
    const failure = classifyHttpFailure(statusCode, rawBody);
    return new LLMProviderError({
        code: failure.code,
        message: `LLM provider request failed for ${model} (status ${statusCode}).`,
        model,
        provider,
        statusCode,
        retryable: failure.retryable,
    });
}

export function prepareMessagesForLiteLLM(messages: LLMMessage[]): LLMMessage[] {
    // LiteLLM router fallbacks can translate cache_control into Gemini
    // CachedContent. That is incompatible with system instructions and tools.
    // Keep the full text context; only drop the provider-specific hint.
    return messages.map((message) => {
        if (!message.cache_control) return message;
        const { cache_control: _cacheControl, ...rest } = message;
        return rest;
    });
}

function hasAssistantPayload(response: LLMResponse): boolean {
    const message = response.choices[0]?.message;
    if (!message) return false;
    const hasText = typeof message.content === "string" && message.content.trim().length > 0;
    const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    return hasText || hasToolCalls;
}

export function shouldUseGeminiNativeStream(model: string, messages: LLMMessage[], geminiFileRefs?: any[]): boolean {
    if (!model.startsWith("gemini/")) return false;
    if (!geminiFileRefs || geminiFileRefs.length === 0) return false;

    const toolCalls = messages.flatMap((message) => message.tool_calls ?? []);
    if (toolCalls.length === 0) return true;

    return toolCalls.every((call) => typeof call.thoughtSignature === "string" && call.thoughtSignature.length > 0);
}

function sanitizeGeminiSchema(value: any): any {
    if (Array.isArray(value)) return value.map(sanitizeGeminiSchema);
    if (!value || typeof value !== "object") return value;

    const out: Record<string, any> = {};
    for (const [key, child] of Object.entries(value)) {
        if (key === "additionalProperties" || key === "$schema" || key === "strict") continue;
        out[key] = sanitizeGeminiSchema(child);
    }
    return out;
}

function buildRequestParams(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 4096,
    options?: LLMCallOptions
) {
    // Modern Claude models (e.g., Opus 4.6, Sonnet 4.6) support 64k - 128k output tokens.
    // We no longer hard-cap them at 8192, allowing the requested maxTokens to pass through.
    const safeMaxTokens = maxTokens || 4096;
    const body: Record<string, any> = {
        model: model === "ds-v4-flash" ? "deepseek-v4-flash" : model,
        messages: prepareMessagesForLiteLLM(messages),
        max_tokens: safeMaxTokens,
        temperature: 0.3,
    };
    const isDeepSeekModel =
        model === "deepseek-chat" ||
        model === "deepseek-reasoner" ||
        model === "deepseek-v4-flash" ||
        model === "ds-v4-flash";

    if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
    }
    if (options?.responseFormat) {
        // DeepSeek exposes JSON object mode but not OpenAI's json_schema envelope.
        // The schema remains enforced by our parser after the model returns.
        body.response_format =
            isDeepSeekModel && options.responseFormat.type === "json_schema"
                ? { type: "json_object" }
                : options.responseFormat;
    }

    let url = `${LITELLM_PROXY}/v1/chat/completions`;
    let headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${MASTER_KEY}`,
    };

    if (isDeepSeekModel) {
        const deepseekApiKey = process.env.DEEPSEEK_API_KEY?.trim();
        if (!deepseekApiKey) {
            throw new Error(`DEEPSEEK_API_KEY is required for direct DeepSeek model ${model}`);
        }
        url = `https://api.deepseek.com/chat/completions`;
        headers["Authorization"] = `Bearer ${deepseekApiKey}`;
        if (options?.thinking) {
            body.thinking = { type: options.thinking };
        } else if (options?.responseFormat) {
            // DeepSeek JSON output is incompatible with thinking mode. V4 enables
            // thinking by default, so every structured call must opt out explicitly.
            body.thinking = { type: "disabled" };
        }
    }

    return { url, headers, body };
}

export async function chatCompletion(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192,
    fallbackAttempts = 0,
    options?: LLMCallOptions
): Promise<LLMResponse> {
    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens, options);

    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(600_000),
            dispatcher: globalDispatcher,
        } as RequestInit);
    } catch (e: any) {
        throw e;
    }

    if (!response.ok) {
        const errText = await response.text();
        const provider = providerForUrl(url);
        const failure = classifyHttpFailure(response.status, errText);
        logHttpFailure({
            model,
            provider,
            statusCode: response.status,
            fallbackAttempt: fallbackAttempts,
            retryable: failure.retryable,
            quotaFailure: failure.quotaFailure,
            rawBody: errText,
        });

        const fallback = failure.quotaFailure ? nextFallbackModel(model, fallbackAttempts) : null;
        if (fallback) {
            return chatCompletion(fallback.model, messages, tools, maxTokens, fallback.nextAttempt, options);
        }

        throw buildHttpError(model, provider, response.status, errText);
    }

    const payload = await response.json() as LLMResponse;
    payload._flowmind = {
        requestedModel: model,
        resolvedModel: String(payload.model || model),
        provider: providerForUrl(url),
        responseCost: Number(response.headers.get("x-litellm-response-cost") || 0) || 0,
    };
    return payload;
}

export async function chatCompletionStream(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192,
    onChunk?: (text: string) => void,
    fallbackAttempts = 0,
    options?: LLMCallOptions
): Promise<LLMResponse> {
    if (shouldUseGeminiNativeStream(model, messages, options?.geminiFileRefs)) {
        const nativeResponse = await handleGeminiNativeStream(model, messages, tools, options!.geminiFileRefs!, maxTokens, onChunk);
        if (hasAssistantPayload(nativeResponse)) {
            return nativeResponse;
        }

        const finishReason = nativeResponse.choices[0]?.finish_reason ?? "unknown";
        console.warn(`[LLM] Gemini native stream returned empty response with finish_reason=${finishReason}; retrying with a safer fallback.`);

        if (String(finishReason).toLowerCase().includes("max") || String(finishReason).toLowerCase().includes("length")) {
            const expandedBudget = Math.max(maxTokens * 2, 32768);
            const expandedRetry = await handleGeminiNativeStream(model, messages, tools, options!.geminiFileRefs!, expandedBudget, onChunk);
            if (hasAssistantPayload(expandedRetry)) {
                return expandedRetry;
            }
        }

        if (tools && tools.length > 0) {
            const directRetry = await handleGeminiNativeStream(model, messages, undefined, options!.geminiFileRefs!, maxTokens, onChunk);
            if (hasAssistantPayload(directRetry)) {
                return directRetry;
            }
        }

        throw new Error(`Gemini native stream returned an empty response (${finishReason}).`);
    }

    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens, options);
    body.stream = true;

    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(600_000),
            dispatcher: globalDispatcher,
        } as RequestInit);
    } catch (e: any) {
        throw e;
    }

    if (!response.ok) {
        const errText = await response.text();
        const provider = providerForUrl(url);
        const failure = classifyHttpFailure(response.status, errText);
        logHttpFailure({
            model,
            provider,
            statusCode: response.status,
            fallbackAttempt: fallbackAttempts,
            retryable: failure.retryable,
            quotaFailure: failure.quotaFailure,
            rawBody: errText,
        });

        const fallback = failure.quotaFailure ? nextFallbackModel(model, fallbackAttempts) : null;
        if (fallback) {
            return chatCompletionStream(fallback.model, messages, tools, maxTokens, onChunk, fallback.nextAttempt, options);
        }

        throw buildHttpError(model, provider, response.status, errText);
    }

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let fullContent = "";
    let finishReason: string = "stop";
    const toolCallAccum: Record<number, { id: string; name: string; arguments: string }> = {};
    let buffer = "";
    let rawText = "";

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const decoded = decoder.decode(value, { stream: true });
        rawText += decoded;
        buffer += decoded;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") break;

            try {
                const chunk = JSON.parse(data);
                const choice = chunk.choices?.[0];
                if (!choice) continue;

                if (choice.finish_reason) finishReason = choice.finish_reason;

                const delta = choice.delta;
                if (!delta) continue;

                if (delta.content) {
                    fullContent += delta.content;
                    onChunk?.(delta.content);
                }

                if (delta.tool_calls) {
                    for (const tc of delta.tool_calls) {
                        const idx = tc.index ?? 0;
                        if (!toolCallAccum[idx]) {
                            toolCallAccum[idx] = { id: tc.id ?? "", name: tc.function?.name ?? "", arguments: tc.function?.arguments ?? "" };
                        } else {
                            if (tc.id) toolCallAccum[idx].id = tc.id;
                            if (tc.function?.name) {
                                // Some proxies repeat the full function.name in every chunk
                                if (!toolCallAccum[idx].name.includes(tc.function.name)) {
                                    toolCallAccum[idx].name += tc.function.name;
                                }
                            }
                            if (tc.function?.arguments) toolCallAccum[idx].arguments += tc.function.arguments;
                        }
                    }
                }
            } catch { } // skip malformed
        }
    }

    const toolCalls = Object.values(toolCallAccum);
    const assembledMessage: LLMMessage = {
        role: "assistant",
        content: fullContent || null,
        ...(toolCalls.length > 0 ? {
            tool_calls: toolCalls.map(tc => ({
                id: tc.id,
                type: "function" as const,
                function: { name: tc.name, arguments: tc.arguments }
            }))
        } : {})
    };

    const assembledResponse: LLMResponse = {
        id: "stream",
        choices: [{
            message: assembledMessage,
            finish_reason: (finishReason as any) || "stop"
        }]
    };

    if (!hasAssistantPayload(assembledResponse)) {
        const raw = rawText.trim();
        if (raw.startsWith("{")) {
            try {
                const nonStreamResponse = JSON.parse(raw) as LLMResponse;
                if (hasAssistantPayload(nonStreamResponse)) {
                    const content = nonStreamResponse.choices[0]?.message?.content;
                    if (typeof content === "string" && content) onChunk?.(content);
                    return nonStreamResponse;
                }
            } catch {
                // Keep the streaming error path below for malformed payloads.
            }
        }
        console.warn(`[LLM] LiteLLM stream returned empty response with finish_reason=${finishReason}; trying fallback before surfacing an error.`);
        if (fallbackAttempts < FALLBACK_MODELS.length) {
            const nextModel = FALLBACK_MODELS[fallbackAttempts] as string;
            return chatCompletionStream(nextModel, messages, tools, maxTokens, onChunk, fallbackAttempts + 1, options);
        }
        throw new Error(`LLM stream returned an empty response (${finishReason}).`);
    }

    return assembledResponse;
}

// ------------------------------------------------------------------------------------------------
// Native Google GenAI bypass to prevent LiteLLM Pydantic validation errors for multimodal doc files
// ------------------------------------------------------------------------------------------------
async function handleGeminiNativeStream(
    model: string,
    messages: LLMMessage[],
    tools: LLMTool[] | undefined,
    geminiFileRefs: any[],
    maxTokens: number,
    onChunk?: (text: string) => void
): Promise<LLMResponse> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY required for native file stream");

    const realModelName = process.env.GEMINI_NATIVE_MODEL || model.replace("gemini/", "");

    const contents: any[] = [];
    let systemInstruction: any = undefined;
    const fileRefsUserIndex = geminiFileRefs.length > 0
        ? messages.findIndex((msg) => msg.role === "user")
        : -1;

    for (const [index, msg] of messages.entries()) {
        if (msg.role === "system") {
            systemInstruction = { parts: [{ text: msg.content }] };
            continue;
        }
        
        const role = msg.role === "assistant" ? "model" : "user";
        const parts: any[] = [];
        
        if (msg.content) {
            parts.push({ text: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content) });
        }

        // Attach Gemini File API references to the original user request. Tool
        // turns append messages later, but the file context should stay with
        // the user's case materials across the whole agent loop.
        if (msg.role === "user" && index === fileRefsUserIndex) {
            for (const ref of geminiFileRefs) {
                parts.push({ fileData: { fileUri: ref.uri, mimeType: ref.mimeType } });
            }
        }

        if (msg.tool_calls) {
            for (const call of msg.tool_calls) {
                const functionCallPart: any = {
                    functionCall: { 
                        name: call.function.name, 
                        args: JSON.parse(call.function.arguments || "{}") 
                    }
                };
                if (call.thoughtSignature) {
                    functionCallPart.thoughtSignature = call.thoughtSignature;
                }
                parts.push(functionCallPart);
            }
        }

        if (msg.role === "tool") {
            let parsedRef: any = { status: "empty" };
            if (typeof msg.content === 'string') {
                try {
                    parsedRef = JSON.parse(msg.content);
                } catch {
                    parsedRef = { raw: msg.content };
                }
            } else if (msg.content) {
                parsedRef = msg.content;
            }
            parts.push({
                functionResponse: {
                    name: msg.name,
                    response: { result: parsedRef }
                }
            });
        }

        contents.push({ role, parts });
    }

    const payload: any = { contents, generationConfig: { temperature: 0.3, maxOutputTokens: maxTokens } };
    if (systemInstruction) {
        payload.systemInstruction = systemInstruction;
    }

    if (tools && tools.length > 0) {
        const functionDeclarations = tools.map((t: any) => ({
             name: t.function.name,
             description: t.function.description,
             parameters: sanitizeGeminiSchema(t.function.parameters)
        }));
        payload.tools = [{ functionDeclarations }];
    }

    const baseUrl = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com";
    const url = `${baseUrl}/v1beta/models/${realModelName}:streamGenerateContent?alt=sse&key=${apiKey}`;

    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        dispatcher: globalDispatcher,
    } as RequestInit);

    if (!res.ok) {
        throw new Error(`Gemini Native Error ${res.status}: ${await res.text()}`);
    }

    return parseGeminiSSEChunk(res, onChunk);
}

async function parseGeminiSSEChunk(res: Response, onChunk?: (text: string) => void): Promise<LLMResponse> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullContent = "";
    const toolCallAccum: any[] = [];
    let finishReason: any = "stop";
    
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        // Gemini SSE looks like:
        // data: {"candidates":[{"content":{"parts":[{"text":"hello"}],"role":"model"},"finishReason":"STOP","index":0,"safetyRatings":[]}],"modelVersion":"gemini-1.5-pro"}
        for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const dataStr = line.slice(6).trim();
            if (!dataStr) continue;

            try {
                const chunk = JSON.parse(dataStr);
                const candidates = chunk.candidates?.[0];
                if (!candidates) continue;
                if (candidates.finishReason) {
                    finishReason = candidates.finishReason === "STOP" ? "stop" : String(candidates.finishReason).toLowerCase();
                }

                for (const part of candidates.content?.parts || []) {
                    if (part.text) {
                        fullContent += part.text;
                        onChunk?.(part.text);
                    }
                    if (part.functionCall) {
                        const thoughtSignature = part.thoughtSignature ?? part.thought_signature;
                        toolCallAccum.push({
                            id: "call_" + require("crypto").randomBytes(8).toString("hex"),
                            type: "function",
                            function: {
                                name: part.functionCall.name,
                                arguments: JSON.stringify(part.functionCall.args ?? {})
                            },
                            ...(typeof thoughtSignature === "string" && thoughtSignature
                                ? { thoughtSignature }
                                : {})
                        });
                    }
                }
            } catch {
                // skip malformed
            }
        }
    }

    const assembledMessage: LLMMessage = {
        role: "assistant",
        content: fullContent || null,
        ...(toolCallAccum.length > 0 ? { tool_calls: toolCallAccum } : {})
    };

    return {
        id: "stream",
        choices: [{
            message: assembledMessage,
            finish_reason: toolCallAccum.length > 0 ? "tool_calls" : finishReason
        }]
    };
}
