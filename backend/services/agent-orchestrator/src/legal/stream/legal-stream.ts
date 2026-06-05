import { getBus } from "./agent-bus";
import { DeepAgent } from "../base-agent";
import { globalVFS } from "../middleware/filesystem";
import { buildInlineTranslationSourceExtractionPrompt, buildUnifiedAgentPrompt } from "../prompts";
import type { PromptContext } from "../prompts";
import { resolveModelByRole } from "../llm/model-routing";
import { chatCompletion, chatCompletionStream } from "../llm/client";

// Tools
import { search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art, propose_oa_strategies } from "../tools";
import { TodoListMiddleware, FilesystemMiddleware } from "../middleware";

let didLogModelRouting = false;

type TranslationTargetLanguage = "zh" | "en";

type TranslationSource = {
    id: string;
    title: string;
    text: string;
    docId?: string;
    parseMode?: "default" | "exact";
    targetLanguage?: TranslationTargetLanguage;
};

function parseJsonObject(raw: unknown): any {
    if (typeof raw !== "string") return null;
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

export function normalizeTargetLanguage(value: unknown): TranslationTargetLanguage | undefined {
    if (typeof value !== "string") return undefined;
    const lower = value.trim().toLowerCase();
    if (lower === "zh" || lower === "chinese" || lower.includes("中文") || lower === "cn") {
        return "zh";
    }
    if (lower === "en" || lower === "english" || lower.includes("英文") || lower.includes("英语") || lower === "us" || lower === "uk") {
        return "en";
    }
    return undefined;
}

function safeTranslationId(value: string, fallback: string): string {
    const cleaned = value.trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
    return cleaned || fallback;
}

function stripInlineDocumentLabel(block: string): string {
    return block.replace(/^\[[^\]\r\n]{1,200}\]\s*\r?\n/, "").trim();
}

function inlineDocumentTitle(block: string, index: number): string {
    const label = block.match(/^\[([^\]\r\n]{1,200})\]/)?.[1]?.trim();
    if (!label) return `Document ${index + 1}`;
    const colonIndex = Math.max(label.lastIndexOf(":"), label.lastIndexOf("："));
    const title = colonIndex >= 0 ? label.slice(colonIndex + 1).trim() : label;
    return title || `Document ${index + 1}`;
}

function sourcesFromInlineBlocks(promptContext?: PromptContext): TranslationSource[] {
    const blocks = promptContext?.inlineDocumentBlocks ?? [];
    return blocks
        .map((block, index): TranslationSource | null => {
            const raw = String(block || "");
            const text = stripInlineDocumentLabel(raw);
            if (!text.trim()) return null;
            const docId = promptContext?.attachmentDocIds?.[index];
            return {
                id: safeTranslationId(docId || `inline_${index + 1}`, `inline_${index + 1}`),
                title: inlineDocumentTitle(raw, index),
                text,
                docId,
                parseMode: docId ? promptContext?.translationSourceParseModeByDocId?.[docId] : undefined,
            } satisfies TranslationSource;
        })
        .filter((source): source is TranslationSource => Boolean(source));
}

async function extractInlineTranslationSource(userQuery: string): Promise<TranslationSource | null> {
    const query = userQuery.trim();
    if (!query) return null;

    try {
        const response = await chatCompletion(
            resolveModelByRole("intent"),
            [
                { role: "system", content: buildInlineTranslationSourceExtractionPrompt() },
                { role: "user", content: query },
            ],
            undefined,
            4096,
            0,
            {
                responseFormat: {
                    type: "json_schema",
                    json_schema: {
                        name: "inline_translation_source",
                        strict: true,
                        schema: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                                sourceText: { type: "string" },
                                targetLanguage: { anyOf: [{ type: "string", enum: ["zh", "en"] }, { type: "null" }] },
                            },
                            required: ["sourceText", "targetLanguage"],
                        },
                    },
                },
            }
        );
        const parsed = parseJsonObject(response.choices[0]?.message?.content);
        const sourceText = typeof parsed?.sourceText === "string" ? parsed.sourceText.trim() : "";
        if (!sourceText) return null;
        return {
            id: "pasted_text",
            title: "Pasted text",
            text: sourceText,
            targetLanguage: normalizeTargetLanguage(parsed?.targetLanguage),
        };
    } catch (err: any) {
        console.warn(`[runTranslationFastPath] Inline source extraction failed: ${err?.message || err}`);
        return null;
    }
}

export async function fetchDocumentSource(
    apiGatewayUrl: string,
    docId: string,
    parseMode: "default" | "exact",
    fallbackToDefault = true
): Promise<TranslationSource | null> {
    const url = `${apiGatewayUrl}/api/v1/internal/documents/${docId}/text?parseMode=${encodeURIComponent(parseMode)}`;
    try {
        const res = await fetch(url);
        if (res.ok) {
            const data = await res.json() as any;
            const text = typeof data?.text === "string" ? data.text.trim() : "";
            if (text) {
                return {
                    id: safeTranslationId(docId, "document"),
                    title: typeof data?.filename === "string" && data.filename.trim() ? data.filename.trim() : docId,
                    text,
                    docId,
                    parseMode: data?.sourceParseMode === "default" || data?.sourceParseMode === "exact" ? data.sourceParseMode : parseMode,
                };
            }
        } else {
            console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: status=${res.status}`);
        }
    } catch (err: any) {
        console.warn(`[runTranslationFastPath] Failed to fetch source for docId=${docId}: ${err?.message || err}`);
    }

    if (parseMode === "exact" && fallbackToDefault) {
        return fetchDocumentSource(apiGatewayUrl, docId, "default", false);
    }
    return null;
}

export async function fetchSourcesFromDocuments(promptContext?: PromptContext): Promise<TranslationSource[]> {
    const docIds = (promptContext?.attachmentDocIds ?? [])
        .filter((docId): docId is string => typeof docId === "string" && docId.length > 0);
    if (docIds.length === 0) return [];

    const apiGatewayUrl = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const sources: TranslationSource[] = [];
    const parseModeByDocId = promptContext?.translationSourceParseModeByDocId ?? {};

    for (let index = 0; index < docIds.length; index++) {
        const docId = docIds[index]!;
        const parseMode = parseModeByDocId[docId] || promptContext?.documentParseMode || "exact";
        const allowDefaultFallback = promptContext?.classifiedIntent !== "translation";
        const source = await fetchDocumentSource(apiGatewayUrl, docId, parseMode, allowDefaultFallback);
        if (source) sources.push({ ...source, id: safeTranslationId(source.id, `document_${index + 1}`) });
    }

    return sources;
}

async function resolveTranslationSources(userQuery: string, promptContext?: PromptContext): Promise<TranslationSource[]> {
    const hasAttachmentDocs = (promptContext?.attachmentDocIds ?? []).some((docId) => typeof docId === "string" && docId.length > 0);
    if (promptContext?.classifiedIntent === "translation" && hasAttachmentDocs) {
        const documents = await fetchSourcesFromDocuments(promptContext);
        if (documents.length > 0) return documents;
    }

    const inline = sourcesFromInlineBlocks(promptContext);
    if (inline.length > 0) return inline;

    const documents = await fetchSourcesFromDocuments(promptContext);
    if (documents.length > 0) return documents;

    const pasted = await extractInlineTranslationSource(userQuery);
    return pasted ? [pasted] : [];
}

function combineSources(sources: TranslationSource[]): string {
    return sources.map((source) => `[${source.title}]\n${source.text}`).join("\n\n").trim();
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

    const sources = await resolveTranslationSources(userQuery, promptContext);
    if (sources.length === 0) {
        throw new Error("Translation source text is empty after document extraction.");
    }

    bus.emit_canvas_intent("translation");
    bus.emit_status("translator", "start", sources.length > 1 ? `Translating ${sources.length} files...` : "Translating document...");

    const translatedDocs: Array<TranslationSource & { draft: string; draftSegmentsJson: string; segmentsJson: string }> = [];

    for (let index = 0; index < sources.length; index++) {
        const source = sources[index]!;
        globalVFS.write("source.txt", source.text);
        bus.emit_vfs("source.txt", source.text);
        bus.emit_tool("translate_document", "running", source.title);

        const startedAt = Date.now();
        const result = await translate_document.execute({
            __threadId: threadId,
            __parseMode: "exact",
            __intent: "translation",
            __attachmentDocIds: source.docId ? [source.docId] : [],
            __translationTerminology: promptContext?.translationTerminology ?? [],
            __translationTargetLanguage: normalizeTargetLanguage(promptContext?.translationTargetLanguage) || source.targetLanguage,
            __currentUserQuery: userQuery,
        });
        const latencyMs = Date.now() - startedAt;

        if (result?.error) {
            bus.emit_tool("translate_document", "error", source.title, latencyMs);
            throw new Error(`${source.title}: ${String(result.error)}`);
        }

        translatedDocs.push({
            ...source,
            draft: String(result?.draft || globalVFS.read("draft.txt") || ""),
            draftSegmentsJson: globalVFS.read("draft_segments.json") || "{}",
            segmentsJson: globalVFS.read("segments.json") || "[]",
        });
        bus.emit_tool("translate_document", "success", source.title, latencyMs);
    }

    if (translatedDocs.length > 1) {
        const manifest = {
            version: 1,
            intent: "translation",
            documents: translatedDocs.map((doc, index) => {
                const id = safeTranslationId(doc.docId || doc.id, `document_${index + 1}`);
                const basePath = `translations/${id}`;
                const sourcePath = `${basePath}/source.txt`;
                const draftPath = `${basePath}/draft.txt`;
                const segmentsPath = `${basePath}/segments.json`;
                const draftSegmentsPath = `${basePath}/draft_segments.json`;
                const translationEditsPath = `${basePath}/translation_edits.json`;
                globalVFS.write(sourcePath, doc.text);
                globalVFS.write(draftPath, doc.draft);
                globalVFS.write(segmentsPath, doc.segmentsJson);
                globalVFS.write(draftSegmentsPath, doc.draftSegmentsJson);
                globalVFS.write(translationEditsPath, "{}");
                bus.emit_vfs(sourcePath, doc.text);
                bus.emit_vfs(draftPath, doc.draft);
                bus.emit_vfs(segmentsPath, doc.segmentsJson);
                bus.emit_vfs(draftSegmentsPath, doc.draftSegmentsJson);
                bus.emit_vfs(translationEditsPath, "{}");
                return {
                    id,
                    title: doc.title,
                    docId: doc.docId,
                    sourcePath,
                    draftPath,
                    segmentsPath,
                    draftSegmentsPath,
                    translationEditsPath,
                };
            }),
        };
        const combinedSource = combineSources(translatedDocs);
        const combinedDraft = translatedDocs.map((doc) => `## ${doc.title}\n\n${doc.draft}`).join("\n\n").trim();
        const manifestJson = JSON.stringify(manifest, null, 2);
        globalVFS.write("translation_manifest.json", manifestJson);
        globalVFS.write("source.txt", combinedSource);
        globalVFS.write("draft.txt", combinedDraft);
        globalVFS.write("translation_edits.json", "{}");
        bus.emit_vfs("translation_manifest.json", manifestJson);
        bus.emit_vfs("source.txt", combinedSource);
        bus.emit_vfs("draft.txt", combinedDraft);
        bus.emit_vfs("translation_edits.json", "{}");
        bus.emit_draft_snapshot(combinedDraft);
        bus.emit_status("translator", "done", "Translation complete");
        await emitTranslationSummary(threadId, userQuery, combinedSource, combinedDraft);
        return;
    }

    globalVFS.write("translation_edits.json", "{}");
    bus.emit_vfs("translation_edits.json", "{}");
    bus.emit_status("translator", "done", "Translation complete");
    await emitTranslationSummary(threadId, userQuery, translatedDocs[0]!.text, translatedDocs[0]!.draft);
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

    if (promptContext?.previousVfsFiles) {
        for (const [filePath, content] of Object.entries(promptContext.previousVfsFiles)) {
            globalVFS.writeSilent(filePath, content);

        }
    }

    try {
        await globalVFS.runWithThread(threadId, async () => {
            const allTools = [search_laws, search_cases, search_patents, write_file, write_canvas_artifacts, read_file, write_todos, translate_document, draft_oa_reply, fetch_prior_art, propose_oa_strategies];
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
