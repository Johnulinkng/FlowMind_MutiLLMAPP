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

export async function chatCompletion(
    model: string,
    messages: LLMMessage[],
    tools?: LLMTool[],
    maxTokens = 4096
): Promise<LLMResponse> {
    const body: Record<string, any> = {
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.1,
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

    // Google Gemini 3.1 workaround: Litellm's proxy falls back to gemini-2.5-pro inappropriately
    if (model.startsWith("gemini/")) {
        const trueModel = model.replace("gemini/", ""); // keep exact string (e.g. gemini-3-flash-preview)
        body.model = trueModel;
        url = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
        headers = {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${process.env.GEMINI_API_KEY}`,
        };
    }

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
