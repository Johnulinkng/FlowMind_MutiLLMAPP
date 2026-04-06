/**
 * LLM Client - wraps the LiteLLM proxy for OpenAI-compatible chat completions.
 * All agent calls go through this client so we have a single audit point.
 */

const LITELLM_PROXY = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
const MASTER_KEY = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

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

    // Gemini: bypass LiteLLM proxy and call Google directly with exact model name
    if (model.startsWith("gemini/")) {
        const trueModel = model.replace("gemini/", "");
        body.model = trueModel;
        url = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
        headers = {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${process.env.GEMINI_API_KEY}`,
        };
    }

    return { url, headers, body };
}

export async function chatCompletion(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192
): Promise<LLMResponse> {
    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens);

    const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`LiteLLM [${model}] error ${response.status}: ${errText}`);
    }

    return response.json() as Promise<LLMResponse>;
}

/**
 * Streaming chat completion — yields text chunks and the final assembled message.
 * onChunk is called for each text delta so callers can emit reply_chunk events in real time.
 * Returns the fully assembled LLMResponse (with tool_calls if any).
 */
export async function chatCompletionStream(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 8192,
    onChunk?: (text: string) => void
): Promise<LLMResponse> {
    const { url, headers, body } = buildRequestParams(model, messages, tools, maxTokens);
    body.stream = true;

    const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
        const errText = await response.text();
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

                // Tool call deltas — accumulate fragments
                if (delta.tool_calls) {
                    for (const tc of delta.tool_calls) {
                        const idx = tc.index ?? 0;
                        if (!toolCallAccum[idx]) {
                            toolCallAccum[idx] = { id: tc.id ?? "", name: tc.function?.name ?? "", arguments: "" };
                        }
                        if (tc.id) toolCallAccum[idx].id = tc.id;
                        if (tc.function?.name) toolCallAccum[idx].name += tc.function.name;
                        if (tc.function?.arguments) toolCallAccum[idx].arguments += tc.function.arguments;
                    }
                }
            } catch {
                // Malformed chunk — skip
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
