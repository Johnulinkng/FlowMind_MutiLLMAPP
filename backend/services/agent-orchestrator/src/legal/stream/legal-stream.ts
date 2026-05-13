import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { buildUnifiedAgentPrompt } from "../prompts";
import type { PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";
import { chatCompletionStream } from "../llm/client";

// Tools
import { search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art } from "../tools";
import { TodoListMiddleware, FilesystemMiddleware } from "../middleware";

let didLogModelRouting = false;

function stripInlineDocumentLabel(block: string): string {
    return block.replace(/^\[[^\]\r\n]{1,200}\]\s*\r?\n/, "").trim();
}

function sourceTextFromInlineBlocks(promptContext?: PromptContext): string {
    const blocks = promptContext?.inlineDocumentBlocks ?? [];
    return blocks
        .map((block) => stripInlineDocumentLabel(String(block || "")))
        .filter((block) => block.trim().length > 0)
        .join("\n\n")
        .trim();
}

async function fetchSourceTextFromDocuments(promptContext?: PromptContext): Promise<string> {
    const docIds = (promptContext?.attachmentDocIds ?? [])
        .filter((docId): docId is string => typeof docId === "string" && docId.length > 0);
    if (docIds.length === 0) return "";

    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const chunks: string[] = [];
    const parseModeByDocId = promptContext?.translationSourceParseModeByDocId ?? {};

    for (const docId of docIds) {
        const parseMode = parseModeByDocId[docId] || promptContext?.documentParseMode || "exact";
        try {
            const res = await fetch(`${apiGatewayUrl}/api/v1/internal/documents/${docId}/text?parseMode=${encodeURIComponent(parseMode)}`);
            if (!res.ok) {
                console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: status=${res.status}`);
                continue;
            }
            const data = await res.json() as any;
            const text = typeof data?.text === "string" ? data.text.trim() : "";
            if (text) chunks.push(text);
        } catch (err: any) {
            console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: ${err?.message || err}`);
        }
    }

    return chunks.join("\n\n").trim();
}

async function resolveTranslationSourceText(promptContext?: PromptContext): Promise<string> {
    const inline = sourceTextFromInlineBlocks(promptContext);
    if (inline) return inline;
    return fetchSourceTextFromDocuments(promptContext);
}

async function emitTranslationSummary(threadId: string, userQuery: string, sourceText: string, draftText: string) {
    const bus = getBus(threadId);
    if (!bus) return;

    try {
        await chatCompletionStream(
            resolveModelByRole("translation"),
            [
                {
                    role: "system",
                    content: "You are FlowMind. In one short, natural Chinese sentence, tell the user the translation is ready in the canvas. Do not include the translated text or internal file names.",
                },
                {
                    role: "user",
                    content: JSON.stringify({
                        request: userQuery,
                        sourceChars: sourceText.length,
                        draftChars: draftText.length,
                    }),
                },
            ],
            [],
            256,
            (text) => bus.emit_reply_chunk(text),
            0
        );
    } catch {
        bus.emit_reply_chunk("翻译已经完成，我已把译文放到画布中。");
    }
}

async function runTranslationFastPath(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    const sourceText = await resolveTranslationSourceText(promptContext);
    if (!sourceText) {
        throw new Error("Translation source text is empty after document extraction.");
    }

    globalVFS.write("source.txt", sourceText);
    bus.emit_canvas_intent("translation");
    bus.emit_vfs("source.txt", sourceText);
    bus.emit_status("translator", "start", "正在翻译文档...");
    bus.emit_tool("translate_document", "running");

    const startedAt = Date.now();
    const result = await translate_document.execute({
        __threadId: threadId,
        __parseMode: "exact",
        __intent: "translation",
        __attachmentDocIds: promptContext?.attachmentDocIds ?? [],
        __translationTerminology: promptContext?.translationTerminology ?? [],
        __currentUserQuery: userQuery,
    });
    const latencyMs = Date.now() - startedAt;

    if (result?.error) {
        bus.emit_tool("translate_document", "error", undefined, latencyMs);
        throw new Error(String(result.error));
    }

    bus.emit_tool("translate_document", "success", undefined, latencyMs);
    bus.emit_status("translator", "done", "Translation complete");
    await emitTranslationSummary(threadId, userQuery, sourceText, String(result?.draft || ""));
}

export async function runLegalStream(
    threadId: string,
    userQuery: string,
    promptContext?: PromptContext
): Promise<void> {
    const bus = getBus(threadId);
    if (!bus) throw new Error(`No AgentBus found for thread ${threadId}`);

    globalVFS.clear(threadId);
    globalVFS.attachThread(threadId);

    try {
        await globalVFS.runWithThread(threadId, async () => {
            const allTools = [search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art];
            const middlewares = [new TodoListMiddleware(), new FilesystemMiddleware()];

            const agent = new DeepAgent("assistant", middlewares, allTools);
            if (!didLogModelRouting) {
                didLogModelRouting = true;
                console.log(
                    `[runLegalStream] model routing unified=${resolveModelByRole("unified")} supervisor=${resolveModelByRole("supervisor")} drafting=${resolveModelByRole("drafting")} translation=${resolveModelByRole("translation")} intent=${resolveModelByRole("intent")} research=${resolveModelByRole("research")} review=${resolveModelByRole("review")}`
                );
            }

            if (promptContext?.classifiedIntent === "translation") {
                await runTranslationFastPath(threadId, userQuery, promptContext);
                return;
            }

            const prompt = buildUnifiedAgentPrompt(promptContext);

            // Build multimodal content if image references exist. Gemini File API
            // documents travel through promptContext so the native Gemini client can
            // attach fileData parts without serializing them as text.
            let finalQuery: any = userQuery;
            const contentParts: any[] = [{ type: "text", text: userQuery }];

            // Vision images (base64 data URIs)
            if (promptContext?.fileUris && promptContext.fileUris.length > 0) {
                contentParts.push(...promptContext.fileUris.map(uri => ({
                    type: "image_url",
                    image_url: { url: uri }
                })));
            }

            if (contentParts.length > 1) {
                finalQuery = contentParts;
            }

            await agent.run(
                { threadId, workspaceId: "default", agentId: "assistant", orgId: promptContext?.orgId },
                finalQuery,
                {
                    model: resolveModelByRole("unified"),
                    systemPrompt: prompt,
                    promptContext,
                    maxIterations: 15
                }
            );
        });

    } catch (err: any) {
        console.error(`[runLegalStream] ERROR for thread=${threadId}:`, err.message ?? err);
        console.error(`[runLegalStream] Stack:`, err.stack ?? "no stack");
        bus.emit_status("error", "error", err.message ?? "Unknown agent error");
    }

    bus.emit_done();
}
