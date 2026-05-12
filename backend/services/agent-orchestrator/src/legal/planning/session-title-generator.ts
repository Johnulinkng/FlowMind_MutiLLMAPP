import { chatCompletion } from "../llm/client";
import { resolveModelByRole } from "../llm/model-routing";
import { buildSessionTitleGeneratorPrompt } from "../prompts";

const MAX_SESSION_TITLE_CHARS = 60;

export interface SessionTitleGenerationResult {
    title: string;
}

export class SessionTitleGenerationError extends Error {
    constructor(message: string, public readonly detail: Record<string, unknown> = {}) {
        super(message);
        this.name = "SessionTitleGenerationError";
    }
}

function safeParseJson(raw: string): any {
    try {
        return JSON.parse(raw);
    } catch {
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) return null;
        try {
            return JSON.parse(match[0]);
        } catch {
            return null;
        }
    }
}

function buildFallbackSessionTitle(query: string): string {
    const cleaned = query
        .trim()
        .replace(/^(请|帮我|帮|你好|您好|麻烦|可以|能否|能|请问|我想|我要|我需要|我想要|我希望)\s*/u, "")
        .replace(/[？?。！!，,、\n\r]+.*/s, "")
        .replace(/\s+/g, " ")
        .trim();

    const fallback = cleaned || "新对话";
    return Array.from(fallback).slice(0, 20).join("").trim() || "新对话";
}

function sanitizeTitle(rawTitle: string, fallback: string): string {
    const cleaned = rawTitle
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/[<>]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned) return fallback;

    const bounded = Array.from(cleaned).slice(0, MAX_SESSION_TITLE_CHARS).join("").trim();
    return bounded || fallback;
}

export async function generateSessionTitle(query: string): Promise<SessionTitleGenerationResult> {
    const prompt = query.trim();
    if (!prompt) {
        throw new SessionTitleGenerationError("Empty query cannot generate session title", {
            code: "SESSION_TITLE_EMPTY_QUERY"
        });
    }

    const fallback = buildFallbackSessionTitle(prompt);
    const model = resolveModelByRole("sessionTitle");

    try {
        const response = await chatCompletion(
            model,
            [
                { role: "system", content: buildSessionTitleGeneratorPrompt() },
                { role: "user", content: prompt }
            ],
            undefined,
            120,
            0.2,
            {
                responseFormat: {
                    type: "json_schema",
                    json_schema: {
                        name: "session_title_generator",
                        strict: true,
                        schema: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                                title: { type: "string" }
                            },
                            required: ["title"]
                        }
                    }
                }
            }
        );

        const finishReason = String(response.choices?.[0]?.finish_reason || "").toLowerCase();
        const raw = response.choices?.[0]?.message?.content;
        const parsed = typeof raw === "string" ? safeParseJson(raw) : null;

        if (finishReason !== "stop") {
            throw new SessionTitleGenerationError("Session title generator did not stop normally", {
                code: "SESSION_TITLE_FINISH_REASON_INVALID",
                finishReason
            });
        }

        const title = sanitizeTitle(String((parsed as any)?.title || ""), fallback);
        return { title };
    } catch (err: any) {
        const known = err instanceof SessionTitleGenerationError ? err : null;
        if (known) throw known;
        throw new SessionTitleGenerationError("Session title generation failed", {
            code: "SESSION_TITLE_GENERATION_EXCEPTION",
            message: err?.message || String(err)
        });
    }
}

