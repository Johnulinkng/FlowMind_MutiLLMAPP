/**
 * LLM Client - wraps the LiteLLM proxy for OpenAI-compatible chat completions.
 * All agent calls go through this client so we have a single audit point.
 */

const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";
const FALLBACK_MODELS = process.env.LLM_FALLBACK_MODELS ? process.env.LLM_FALLBACK_MODELS.split(",") : ["gpt-5.4"];


export interface LLMMessage {
    role: "system" | "user" | "assistant" | "tool";
    content: string | null | any[];
    tool_call_id?: string;
    tool_calls?: LLMToolCall[];
    name?: string;
}

export interface LLMToolCall {
    id: string;
    type: "function";
    function: {
        name: string;
        arguments: string; // JSON string
    };
}

export interface LLMTool {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters?: Record<string, any>;
    };
}

export interface LLMResponse {
    id: string;
    choices: Array<{
        message: LLMMessage;
        finish_reason: "stop" | "tool_calls" | "length";
    }>;
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
    };
}

function buildRequestParams(model: string, messages: LLMMessage[], tools?: LLMTool[], maxTokens = 8192) {
    const body: Record<string, any> = {
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.3,
    };

    if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
    }

    let url = `${LITELLM_PROXY}/v1/chat/completions`;
    let headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${MASTER_KEY}`,
    };

    if (model === "deepseek-chat" || model === "deepseek-reasoner") {
        url = `https://api.deepseek.com/chat/completions`;
        headers["Authorization"] = `Bearer ${process.env.DEEPSEEK_API_KEY || ""}`;
    }

    return { url, headers, body };
}

export async function chatCompletion(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192,
    fallbackAttempts = 0
): Promise<LLMResponse> {
    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens);

    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(120000)
        });
    } catch (e: any) {
        if (model !== "deepseek-chat") {
            console.warn(`[LLM Client] Proxy network error (${e.message}). Bypassing proxy to use DeepSeek direct API...`);
            return chatCompletion("deepseek-chat", messages, tools, maxTokens, fallbackAttempts);
        }
        throw e;
    }

    if (!response.ok) {
        const errText = await response.text();
        const errLower = errText.toLowerCase();
        const isBalanceError = response.status === 402 || 
                               errLower.includes("insufficient") || 
                               errLower.includes("balance") || 
                               errLower.includes("quota");

        if (isBalanceError && fallbackAttempts < FALLBACK_MODELS.length) {
            const nextModel = FALLBACK_MODELS[fallbackAttempts] as string;
            console.warn(`[LLM Client] Model ${model} failed with balance/quota error. Falling back to ${nextModel}...`);
            return chatCompletion(nextModel, messages, tools, maxTokens, fallbackAttempts + 1);
        }

        if (model !== "deepseek-chat") {
            console.warn(`[LLM Client] API Error ${response.status}. Bypassing proxy to use DeepSeek direct API...`);
            return chatCompletion("deepseek-chat", messages, tools, maxTokens, fallbackAttempts);
        }

        throw new Error(`LiteLLM [${model}] error ${response.status}: ${errText}`);
    }

    return response.json() as Promise<LLMResponse>;
}

/**
 * Streaming chat completion â€?yields text chunks and the final assembled message.
 * onChunk is called for each text delta so callers can emit reply_chunk events in real time.
 * Returns the fully assembled LLMResponse (with tool_calls if any).
 */
export async function chatCompletionStream(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192,
    onChunk?: (text: string) => void,
    fallbackAttempts = 0
): Promise<LLMResponse> {
    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens);
    body.stream = true;

    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(120000)
        });
    } catch (e: any) {
        if (model !== "deepseek-chat") {
            console.warn(`[LLM Client] Proxy network error stream (${e.message}). Bypassing proxy to use DeepSeek direct API...`);
            return chatCompletionStream("deepseek-chat", messages, tools, maxTokens, onChunk, fallbackAttempts);
        }
        throw e;
    }

    if (!response.ok) {
        const errText = await response.text();
        const errLower = errText.toLowerCase();
        const isBalanceError = response.status === 402 || 
                               errLower.includes("insufficient") || 
                               errLower.includes("balance") || 
                               errLower.includes("quota");

        if (isBalanceError && fallbackAttempts < FALLBACK_MODELS.length) {
            const nextModel = FALLBACK_MODELS[fallbackAttempts] as string;
            console.warn(`[LLM Client] Model ${model} failed with balance/quota error. Falling back to ${nextModel}...`);
            return chatCompletionStream(nextModel, messages, tools, maxTokens, onChunk, fallbackAttempts + 1);
        }

        if (model !== "deepseek-chat") {
            console.warn(`[LLM Client] API Error ${response.status} in stream. Bypassing proxy to use DeepSeek direct API...`);
            return chatCompletionStream("deepseek-chat", messages, tools, maxTokens, onChunk, fallbackAttempts);
        }

        throw new Error(`LiteLLM stream [${model}] error ${response.status}: ${errText}`);
    }

    // Parse SSE stream
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    let fullContent = "";
    let finishReason: string = "stop";
    // Accumulate tool call fragments across chunks
    const toolCallAccum: Record<number, { id: string; name: string; arguments: string }> = {};

    let buffer = "";
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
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

                // Text content delta
                if (delta.content) {
                    fullContent += delta.content;
                    onChunk?.(delta.content);
                }

                // Tool call deltas â€?accumulate fragments
                if (delta.tool_calls) {
                    for (const tc of delta.tool_calls) {
                        const idx = tc.index ?? 0;
                        if (!toolCallAccum[idx]) {
                            toolCallAccum[idx] = { id: tc.id ?? "", name: tc.function?.name ?? "", arguments: "" };
                        }
                        if (tc.id) toolCallAccum[idx].id = tc.id;
                        if (tc.function?.name) {
                            if (!toolCallAccum[idx].name.includes(tc.function.name)) {
                                toolCallAccum[idx].name += tc.function.name;
                            }
                        }
                        if (tc.function?.arguments) toolCallAccum[idx].arguments += tc.function.arguments;
                    }
                }
            } catch {
                // Malformed chunk â€?skip
            }
        }
    }

    // Assemble final response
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

    return {
        id: "stream",
        choices: [{
            message: assembledMessage,
            finish_reason: (finishReason as any) || "stop"
        }]
    };
}
