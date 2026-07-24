import type { Middleware, AgentContext } from "./middleware";
import type { Tool } from "./tools";
import { chatCompletionStream, type LLMMessage, type LLMTool } from "./llm/client";
import { getBus } from "./stream/agent-bus";
import { globalVFS } from "./middleware/filesystem";
import { buildCanvasReadyReplyPrompt, type PromptContext } from "./prompts";
import { isOaIntent, mapOaArtifactsToDualDocs, normalizeCanvasArtifacts } from "./oa-artifacts";

export interface AgentRunOptions {
    model: string;
    systemPrompt: string;
    maxIterations?: number;
    promptContext?: PromptContext;
}

const SOURCE_CONTAMINATION_MARKERS = [
    "Tools Available",
    "回复保密规则",
    "write_file",
    "write_canvas_artifacts",
    "draft_oa_reply",
    "translate_document",
    "[CONVERSATION HISTORY]",
    "You are FlowMind",
];

function looksLikePromptContamination(text: string): boolean {
    const sample = text.slice(0, 6000);
    return SOURCE_CONTAMINATION_MARKERS.some(marker => sample.includes(marker));
}

async function fetchExactSourceTextFromDocs(promptContext?: PromptContext): Promise<string> {
    const docIds = (promptContext?.attachmentDocIds ?? []).filter((docId): docId is string => typeof docId === "string" && docId.length > 0);
    if (docIds.length === 0) return "";

    const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
    const chunks: string[] = [];

    for (const docId of docIds) {
        try {
            const res = await fetch(`${API_GATEWAY_URL}/api/v1/internal/documents/${docId}/text?parseMode=exact`);
            if (!res.ok) {
                console.error(`[BaseAgent] Failed to fetch source for docId=${docId}: status=${res.status}`);
                continue;
            }
            const data = await res.json() as any;
            const text = typeof data?.text === "string" ? data.text.trim() : "";
            if (text.length > 0) {
                chunks.push(text);
            }
        } catch (err: any) {
            console.error(`[BaseAgent] Failed to fetch source for docId=${docId}:`, err?.message || err);
        }
    }

    if (chunks.length === 0) return "";
    return chunks.join("\n\n");
}

/**
 * DeepAgent - real agentic execution loop.
 *
 * Flow:
 *  1. Run all middleware preProcess hooks (inject VFS, skills, etc.)
 *  2. Call LiteLLM with the current message list + tool definitions.
 *  3. If the model returns tool_calls: execute each tool, append results, loop.
 *  4. If finish_reason === "stop": run postProcess middleware and return.
 *  5. Hard cap at maxIterations to prevent infinite loops.
 */
export class DeepAgent {
    constructor(
        public readonly id: string,
        private readonly middlewares: Middleware[],
        private readonly tools: Tool[]
    ) { }

    async run(context: AgentContext, input: any, opts: AgentRunOptions) {
        let currentInput = input;

        // 1. Pre-process middleware (inject VFS, todos, skills etc.)
        for (const mw of this.middlewares) {
            if (mw.preProcess) {
                currentInput = await mw.preProcess(context, currentInput);
            }
        }

        // 2. Build structured multi-message list
        //
        // Architecture (per user's design):
        //   [0] system  — slim role definition (~3k chars, stable)
        //   [1] user    — <documents>...</documents> (inline doc blocks, cache_control)
        //   [2] assistant — virtual confirmation ("已读取全部文件")
        //   [3..N-1]     — trimmed conversation history (newest-first accumulation)
        //   [N] user    — current user query
        //
        // Priority when context overflows:
        //   current query > document content > history (only history is droppable)

        const messages: LLMMessage[] = [
            { role: "system", content: opts.systemPrompt },
        ];

        // --- Document context block (separated from system prompt) ---
        const MAX_DOC_CONTEXT_CHARS = 300_000;
        let docBlocks = [...(opts.promptContext?.inlineDocumentBlocks ?? [])];
        const hasDocuments = docBlocks.length > 0;
        const prevFiles = opts.promptContext?.previousVfsFiles;
        const hasPrevFiles = prevFiles && Object.keys(prevFiles).length > 0;

        if (hasDocuments || hasPrevFiles) {
            const userContentParts: string[] = [];
            if (hasDocuments) {
                const totalDocChars = docBlocks.reduce((sum, b) => sum + b.length, 0);
                if (totalDocChars > MAX_DOC_CONTEXT_CHARS) {
                    console.warn(`[DeepAgent] Document content ${totalDocChars} chars exceeds ${MAX_DOC_CONTEXT_CHARS} limit. Trimming proportionally.`);
                    const ratio = MAX_DOC_CONTEXT_CHARS / totalDocChars;
                    docBlocks = docBlocks.map(block => {
                        const maxLen = Math.floor(block.length * ratio);
                        if (block.length <= maxLen) return block;
                        return block.substring(0, maxLen) + "\n\n...(文档内容过长，已截取前部分)...";
                    });
                }
                userContentParts.push(`<documents>\n${docBlocks.join("\n\n")}\n</documents>`);
            } else {
                userContentParts.push(`<documents>\n(No new documents attached. Please check the existing canvas drafts below.)\n</documents>`);
            }

            messages.push({
                role: "user",
                content: userContentParts.join("\n\n"),
                cache_control: { type: "ephemeral" },
            });

            // Virtual confirmation turn — keeps user/assistant alternation correct
            let confirmationContent = "已读取当前提供的文件片段，可以开始分析。";
            if (hasPrevFiles) {
                const titles = opts.promptContext?.canvasWorkspace?.artifacts
                    ?.map((artifact) => artifact.title)
                    .filter(Boolean) ?? [];
                confirmationContent += titles.length > 0
                    ? `\n\n工作区已有 ${titles.join("、")}；正文未重复注入，需要时请按需读取。`
                    : "\n\n工作区已有 Canvas 草稿；正文未重复注入，需要时请按需读取。";
            }

            messages.push({
                role: "assistant",
                content: confirmationContent,
            });

            console.log(`[DeepAgent] Document slot: ${docBlocks.length} blocks, prevVfsCount=${Object.keys(prevFiles || {}).length}`);
        }

        // --- Trimmed conversation history ---
        const structuredHistory = opts.promptContext?.structuredHistory ?? [];
        if (structuredHistory.length > 0) {
            const MAX_HISTORY_CHARS = 30_000;
            let charBudget = MAX_HISTORY_CHARS;
            const kept: { role: string; content: string }[] = [];

            // Accumulate from newest to oldest
            for (let i = structuredHistory.length - 1; i >= 0; i--) {
                const msg = structuredHistory[i]!;
                const len = (msg.content ?? "").length;
                if (charBudget - len < 0 && kept.length > 0) break;
                charBudget -= len;
                kept.unshift(msg);
            }

            // Ensure history starts with a user message (API requirement)
            while (kept.length > 0 && kept[0]!.role === "assistant") {
                kept.shift();
            }

            if (kept.length > 0) {
                const trimmedCount = structuredHistory.length - kept.length;
                if (trimmedCount > 0) {
                    console.log(`[DeepAgent] Trimmed ${trimmedCount}/${structuredHistory.length} history messages (budget=${MAX_HISTORY_CHARS})`);
                }
                for (const h of kept) {
                    messages.push({
                        role: h.role === "assistant" ? "assistant" : "user",
                        content: h.content ?? "",
                    });
                }
            }
        }

        // --- Current user query (always last, highest priority) ---
        messages.push({
            role: "user",
            content: Array.isArray(currentInput) ? currentInput : (typeof currentInput === "string" ? currentInput : JSON.stringify(currentInput)),
        });

        // 3. Build tool schema for the LLM
        const toolSchemas: LLMTool[] = this.tools.map(t => {
            const properties: Record<string, any> = {};
            const required: string[] = [];
            
            if (t.name.startsWith("search_")) {
                properties.query = { type: "string", description: "The search query to search for." };
                required.push("query");
            } else if (t.name === "read_file") {
                properties.path = { type: "string", description: "Virtual workspace file path, such as facts.txt or draft.txt." };
                required.push("path");
            } else if (t.name === "read_document_section") {
                properties.query = { type: "string", description: "Optional search query or keyword to find within the documents." };
                properties.docId = { type: "string", description: "Optional document ID or filename to restrict search." };
                properties.pageNumber = { type: "number", description: "Optional indexed page number to read exactly." };
                properties.sectionId = { type: "string", description: "Optional section id from the OA document index." };
            } else if (t.name === "read_canvas_draft") {
                // No properties needed
            } else if (t.name === "write_file") {
                properties.path = { type: "string", description: "File path in the virtual filesystem." };
                properties.content = { type: "string", description: "File content to write." };
                required.push("path", "content");
            } else if (t.name === "write_canvas_artifacts") {
                properties.intent = { type: "string", description: "Non-OA canvas intent, for example document_drafting, patent_analysis, or legal_opinion. For patent OA reply drafting, call draft_oa_reply instead." };
                properties.artifacts = {
                    type: "array",
                    description: "Non-OA structured documents to render in the canvas. The model decides the number and titles.",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string" },
                            title: { type: "string" },
                            summary: { type: "string", description: "One concise sentence describing the document's actual subject and outcome." },
                            kind: { type: "string" },
                            content: { type: "string" },
                        },
                        required: ["title", "summary", "content"],
                    },
                };
                required.push("artifacts");
            } else if (t.name === "draft_oa_reply") {
                properties.strategyInstruction = {
                    type: "string",
                    description: "The user's selected OA strategy and drafting preference, including route, key features to argue or amend, and any forbidden concessions.",
                };
                properties.selectedOption = {
                    type: "object",
                    description: "Optional full OA strategy option object from the user's clicked strategy card, including id, label, description, risk, and prompt.",
                    additionalProperties: true,
                };
                properties.caseNotes = {
                    type: "string",
                    description: "Optional concise case notes or constraints that are not already obvious from the attached documents.",
                };
                required.push("strategyInstruction");
            } else if (t.name === "propose_oa_strategies") {
                properties.question = {
                    type: "string",
                    description: "A short user-facing question asking the user to choose an OA reply strategy.",
                };
                properties.options = {
                    type: "array",
                    description: "Two to three practical OA reply strategy cards for the user to choose from.",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string", description: "Stable short id, for example pure_argument or amend_and_argue." },
                            label: { type: "string", description: "Short card title." },
                            description: { type: "string", description: "One or two sentences explaining the route." },
                            risk: { type: "string", description: "Concise risk or tradeoff for this route." },
                            prompt: { type: "string", description: "The full instruction to use if the user selects this strategy." },
                        },
                        required: ["id", "label", "description", "risk", "prompt"],
                    },
                };
                required.push("question", "options");
            } else if (t.name === "write_todos") {
                properties.todos = { type: "array", items: { type: "string" }, description: "TODO list items." };
                required.push("todos");
            } else {
                properties.query = { type: "string", description: "Generic query." };
                properties.path = { type: "string", description: "Generic path." };
                properties.content = { type: "string", description: "Generic content." };
            }

            return {
                type: "function",
                function: {
                    name: t.name,
                    description: t.description,
                    parameters: {
                        type: "object",
                        properties,
                        required,
                    },
                },
            };
        });

        // 4. Tool lookup map
        const toolMap = new Map(this.tools.map(t => [t.name, t]));
        
        const bus = getBus(context.threadId);

        // 5. Agentic loop
        const maxIterations = opts.maxIterations ?? 10;
        let iterations = 0;
        let lastMessage: LLMMessage = { role: "assistant", content: null };

        let didEmitStatus = false;
        let drewDraftFile = false;
        let didAttemptOaDraft = false;
        // Track whether the current iteration is a tool-call turn
        let inToolCallTurn = false;
        // Set to true when translate_document tool is called — used to correctly
        // label write_file as translation rather than re-detecting from keywords
        let isTranslationMode = false;
        while (iterations < maxIterations) {
            iterations++;

            // Map the generic agent intent to the frontend's 3-panel semantic steps
            let uiAgentState = this.id;
            if (lastMessage.tool_calls?.some(t => t.function.name.startsWith("search_"))) {
                uiAgentState = "researcher";
            }
            if (lastMessage.tool_calls?.some(t => t.function.name === "write_file")) {
                uiAgentState = "drafter";
            }
            if (lastMessage.tool_calls?.some(t => t.function.name === "write_canvas_artifacts" || t.function.name === "draft_oa_reply")) {
                uiAgentState = "drafter";
            }

            // Only emit reasoning steps if we have passed the initial chat response
            // OR if we already committed to reasoning.
            if (iterations > 1) {
                bus?.emit_status(uiAgentState, "start", `Reasoning step ${iterations}...`);
                didEmitStatus = true;
            }

            // Reset per-turn flag: allow reply_chunk for the final "stop" turn even after draft
            inToolCallTurn = false;

            console.log(`[DeepAgent] Iteration ${iterations}: model=${opts.model}, messages=${messages.length}, tools=${toolSchemas.length}, hasGeminiRefs=${!!(opts.promptContext?.geminiFileRefs?.length)}`);
            const response = await chatCompletionStream(
                opts.model, messages, toolSchemas, 16384,
                (text) => {
                    // Stream text tokens in real time
                    // Suppress during tool-call turns (draft content is streamed via emit_chunk)
                    if (!inToolCallTurn) {
                        bus?.emit_reply_chunk(text);
                    }
                },
                0,
                { geminiFileRefs: opts.promptContext?.geminiFileRefs }
            );
            const choice = response.choices[0];
            if (!choice) break;

            lastMessage = choice.message;

            // Append the assistant's reply to history
            messages.push(lastMessage);

            if (String(choice.finish_reason) === "stop" || String(choice.finish_reason) === "length" || String(choice.finish_reason) === "max_tokens") {
                console.log(`[DeepAgent] Iteration ${iterations} finished with reason: ${choice.finish_reason}`);
                const replyContent = typeof lastMessage.content === "string" ? lastMessage.content.trim() : "";
                if (replyContent.length === 0 && iterations === 1) {
                    console.warn(`[DeepAgent] LLM returned empty response on first iteration. model=${opts.model}, messagesLen=${messages.length}, promptLen=${opts.systemPrompt?.length ?? 0}`);
                    bus?.emit_status(this.id, "error", "模型返回了空响应，可能是上下文过长。请稍后重试或缩短对话历史。");
                }
                if (didEmitStatus) {
                    bus?.emit_status(this.id, "done", `Response complete`);
                }
                // reply_chunk already emitted token-by-token via onChunk above
                break;
            }

            if (choice.finish_reason === "tool_calls" && lastMessage.tool_calls) {
                // OpenAI limits tool_call_id to 64 chars. Gemini often generates >100 chars.
                // We truncate them here in the assistant message so that subsequent tool messages
                // and future fallback requests to OpenAI do not crash with length errors.
                for (const tc of lastMessage.tool_calls) {
                    if (tc.id && tc.id.length > 60) {
                        // Keep prefix 'call_' and take a slice of the hash to ensure uniqueness
                        tc.id = "call_" + tc.id.replace(/[^a-zA-Z0-9]/g, "").slice(-40);
                    }
                }

                // Mark this as a tool-call turn so next iteration's onChunk knows
                inToolCallTurn = true;
                if (iterations === 1) {
                    // Late emit the first step if we just decided to use tools
                    bus?.emit_status("supervisor", "start", `Analyzing intent...`);
                    didEmitStatus = true;
                }
                // Execute each tool call in sequence and feed results back
                for (const tc of lastMessage.tool_calls) {
                    const toolFnName = tc.function.name?.includes("write_file") ? "write_file" : tc.function.name;
                    const toolFn = toolMap.get(toolFnName);
                    let toolResult: any;
                    let translationSourceText = "";

                    // Mark translation mode when translate_document tool is invoked
                    // and eagerly fetch + emit source document text so the left
                    // comparison pane populates before streaming begins.
                    if (toolFnName === "translate_document") {
                        isTranslationMode = true;
                        translationSourceText = await fetchExactSourceTextFromDocs(opts.promptContext);
                        if (translationSourceText.length === 0) {
                            console.log("[BaseAgent] No attachmentDocIds source text available for translation");
                        } else if (looksLikePromptContamination(translationSourceText)) {
                            throw new Error("Source document text rejected due to prompt contamination markers");
                        } else {
                            globalVFS.write("source.txt", translationSourceText);
                            console.log(`[BaseAgent] Emitted source.txt from attachmentDocIds (${translationSourceText.length} chars)`);
                        }
                    }

                    if (toolFnName === "draft_oa_reply") {
                        if (didAttemptOaDraft) {
                            const message = "OA formal drafting already failed once in this turn; stopping instead of retrying the same drafting pipeline.";
                            console.warn(`[BaseAgent] ${message}`);
                            bus?.emit_tool(toolFnName, "error", undefined, 0);
                            bus?.emit_status("drafter", "error", "OA 正式起草没有完成，我已经停止自动重试，避免反复回到策略选择。请稍后重试或让我继续排查后台阶段错误。");
                            bus?.emit_reply_chunk("这次 OA 正式起草没有完整生成，我已经停止自动重试，避免反复回到策略选择。后台会记录具体失败阶段，方便继续排查。");
                            return;
                        }
                        didAttemptOaDraft = true;
                    }

                    bus?.emit_tool(toolFnName, "running", tc.function.arguments);
                    const startTime = Date.now();
                    console.log(`[BaseAgent] Tool start: ${toolFnName}`);

                    if (toolFn) {
                        let args: any = {};
                        try {
                            args = JSON.parse(tc.function.arguments || "{}");
                        } catch (parseError) {
                            // Fallback heuristic for Gemini: LLMs often produce invalid JSON by failing to escape
                            // newlines/quotes inside large content strings (e.g. full document translations).
                            const argStr = tc.function.arguments || "";

                            // Extract path — always a short safe string
                            const pathMatch = argStr.match(/"path"\s*:\s*"([^"]+)"/);
                            if (pathMatch) args.path = pathMatch[1];

                            // Extract content: find the index right after `"content":` and grab everything
                            // until the very end, stripping the trailing `"}` or `" }` closer.
                            // This is more robust than a greedy regex when content has unescaped quotes.
                            const contentKeyIdx = argStr.indexOf('"content"');
                            if (contentKeyIdx !== -1) {
                                // Find the opening quote of the value
                                const colonIdx = argStr.indexOf(':', contentKeyIdx + 9);
                                const openQuoteIdx = argStr.indexOf('"', colonIdx + 1);
                                if (openQuoteIdx !== -1) {
                                    // Grab everything after the opening quote, then strip the trailing JSON closer
                                    let raw = argStr.slice(openQuoteIdx + 1);
                                    // Remove trailing `"}` or `" }` — the JSON object closer
                                    raw = raw.replace(/"\s*\}\s*$/, "");
                                    // Unescape common sequences that LLMs sometimes double-escape
                                    args.content = raw.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"');
                                }
                            }

                            if (!args.path && !args.content) {
                                if (toolFnName === "write_canvas_artifacts" && argStr.includes("oa_drafting")) {
                                    args.intent = "oa_drafting";
                                    args.artifacts = [];
                                }
                            }

                            if (!args.path && !args.content && !args.intent) {
                                console.error(`[BaseAgent] JSON parse and heuristic both failed for tool ${toolFnName}. Raw arguments: ${argStr}`);
                                // Do not crash the entire agent. Just pass an empty object or a special error flag.
                                args = { _jsonParseFailed: true, _rawArguments: argStr };
                            }
                        }

                        try {
                            // Inject threadId so tools can access the AgentBus for streaming
                            args.__threadId = context.threadId;
                            if (opts.promptContext?.documentParseMode) args.__parseMode = opts.promptContext.documentParseMode;
                            if (opts.promptContext?.classifiedIntent) args.__intent = opts.promptContext.classifiedIntent;
                            if (opts.promptContext?.attachmentDocIds) args.__attachmentDocIds = opts.promptContext.attachmentDocIds;
                            if (opts.promptContext?.geminiFileRefs) args.__geminiFileRefs = opts.promptContext.geminiFileRefs;
                            if (opts.promptContext?.translationTerminology) args.__translationTerminology = opts.promptContext.translationTerminology;
                            if (toolFnName === "translate_document" && translationSourceText) args.__sourceText = translationSourceText;
                            if (opts.promptContext?.userPreferences) args.__translationStylePreferences = opts.promptContext.userPreferences;
                            if (docBlocks.length > 0) args.__documentContext = docBlocks.join("\n\n");
                            if (opts.promptContext?.structuredHistory) args.__structuredHistory = opts.promptContext.structuredHistory;
                            if (opts.promptContext?.availableDocuments) args.__availableDocuments = opts.promptContext.availableDocuments;
                            if (opts.promptContext?.oaDocumentIndex) args.__oaDocumentIndex = opts.promptContext.oaDocumentIndex;
                            if (opts.promptContext?.oaCoverageManifest) args.__oaCoverageManifest = opts.promptContext.oaCoverageManifest;
                            args.__currentUserQuery = Array.isArray(currentInput)
                                ? JSON.stringify(currentInput)
                                : (typeof currentInput === "string" ? currentInput : JSON.stringify(currentInput));
                            // Inject orgId for tools that need it
                            if (context.orgId) args.__orgId = context.orgId;
                            if (
                                toolFnName === "write_file" &&
                                isTranslationMode &&
                                drewDraftFile &&
                                args.path === "draft.txt"
                            ) {
                                toolResult = { status: "ignored", reason: "translation draft already produced by translate_document pipeline" };
                            } else {
                                toolResult = await toolFn.execute(args);
                            }

                            // translate_document now runs a full segmented translation pipeline
                            // and writes draft.txt directly via VFS.
                            if (
                                toolFnName === "translate_document" &&
                                toolResult &&
                                !toolResult.error &&
                                (toolResult.artifact === "draft.txt" || toolResult.status === "translated")
                            ) {
                                drewDraftFile = true;
                                bus?.emit_canvas_intent("translation");
                            }

                            if (toolFnName === "write_canvas_artifacts" && !toolResult?.error) {
                                const artifacts = Array.isArray(args.artifacts) ? args.artifacts : [];
                                const normalizedArtifacts = normalizeCanvasArtifacts(artifacts);
                                if (normalizedArtifacts.length > 0) {
                                    const artifactIntent = String(args.intent || "document_drafting").trim() || "document_drafting";
                                    const payload = JSON.stringify({ intent: artifactIntent, artifacts: normalizedArtifacts }, null, 2);
                                    if (isOaIntent(artifactIntent)) {
                                        bus?.emit_canvas_intent("oa_drafting");
                                        const mapped = mapOaArtifactsToDualDocs(normalizedArtifacts);
                                        // OA snapshot semantics: always emit both slots (including empty strings)
                                        // to clear any stale content in the client state.
                                        bus?.emit_vfs("opinion_response.txt", mapped.opinionResponse);
                                        bus?.emit_vfs("claims_amendment.txt", mapped.claimsAmendment);
                                    } else {
                                        bus?.emit_canvas_intent(artifactIntent);
                                    }
                                    bus?.emit_vfs("canvas_artifacts.json", payload);
                                    drewDraftFile = true;
                                }
                            }

                            if (toolFnName === "draft_oa_reply" && !toolResult?.error) {
                                const rawPayload = globalVFS.read("canvas_artifacts.json");
                                if (rawPayload) {
                                    try {
                                        const parsedPayload = JSON.parse(rawPayload) as any;
                                        const artifactIntent = String(parsedPayload?.intent || "oa_drafting").trim() || "oa_drafting";
                                        const normalizedArtifacts = normalizeCanvasArtifacts(Array.isArray(parsedPayload?.artifacts) ? parsedPayload.artifacts : []);
                                        if (normalizedArtifacts.length > 0) {
                                            const payload = JSON.stringify({ intent: artifactIntent, artifacts: normalizedArtifacts }, null, 2);
                                            bus?.emit_canvas_intent("oa_drafting");
                                            const mapped = mapOaArtifactsToDualDocs(normalizedArtifacts);
                                            bus?.emit_vfs("opinion_response.txt", mapped.opinionResponse);
                                            bus?.emit_vfs("claims_amendment.txt", mapped.claimsAmendment);
                                            bus?.emit_vfs("canvas_artifacts.json", payload);
                                            drewDraftFile = true;
                                        }
                                    } catch (err: any) {
                                        toolResult = { error: `Failed to emit OA drafting artifacts: ${err?.message || err}` };
                                    }
                                }
                            }

                            // Emit VFS update so frontend can access all written files
                            if (toolFnName === "write_file") {
                                bus?.emit_vfs(args.path, args.content);

                                // OA dual-document detection — opinion_response.txt / claims_amendment.txt
                                const isOaFile = args.path === "opinion_response.txt" || args.path === "claims_amendment.txt";
                                if (isOaFile) {
                                    bus?.emit_canvas_intent("oa_drafting");
                                    drewDraftFile = true;
                                }

                                // Standard draft.txt canvas trigger
                                if (args.path === "draft.txt") {
                                    const isTranslation = isTranslationMode || opts.promptContext?.classifiedIntent === "translation";
                                    
                                    bus?.emit_canvas_intent(isTranslation ? "translation" : "document_drafting");
                                    drewDraftFile = true;

                                    // For translation: emit source doc text so the left pane is populated.
                                    if (isTranslation) {
                                        const existingSource = globalVFS.read("source.txt") ?? "";
                                        if (!existingSource) {
                                            const sourceText = await fetchExactSourceTextFromDocs(opts.promptContext);
                                            if (sourceText.length > 0) {
                                                if (looksLikePromptContamination(sourceText)) {
                                                    throw new Error("Source document text rejected due to prompt contamination markers");
                                                }
                                                globalVFS.write("source.txt", sourceText);
                                            }
                                        }
                                    }


                                    // Stream chunks to the frontend canvas
                                    const chunkSize = 100;
                                    const safeContent = args.content || "";
                                    for (let i = 0; i < safeContent.length; i += chunkSize) {
                                        bus?.emit_chunk(safeContent.slice(i, i + chunkSize));
                                        await new Promise<void>(resolve => setTimeout(resolve, 5));
                                    }
                                }
                            }
                        } catch (e: any) {
                            toolResult = { error: `Tool execution failed: ${e.message}` };
                        }
                    } else {
                        toolResult = { error: `Unknown tool: ${tc.function.name}` };
                    }
                    
                    const latencyMs = Date.now() - startTime;
                    if (toolResult?.error) {
                        console.error(`[BaseAgent] Tool failed: ${toolFnName} latencyMs=${latencyMs} error=${toolResult.error}`);
                    } else {
                        console.log(`[BaseAgent] Tool success: ${toolFnName} latencyMs=${latencyMs}`);
                    }

                    bus?.emit_tool(toolFnName, toolResult.error ? "error" : "success", undefined, latencyMs);

                    if (toolFnName === "translate_document" && toolResult?.error) {
                        bus?.emit_status("translator", "error", String(toolResult.error), { retryable: true });
                        throw new Error(String(toolResult.error));
                    }

                    if (toolFnName === "draft_oa_reply" && toolResult?.error) {
                        bus?.emit_status("drafter", "error", "OA 正式起草没有完成，我已经停止自动重试，避免反复回到策略选择。请稍后重试或让我继续排查后台阶段错误。");
                        bus?.emit_reply_chunk("这次 OA 正式起草没有完整生成，我已经停止自动重试，避免反复回到策略选择。后台会记录具体失败阶段，方便继续排查。");
                        return;
                    }

                    messages.push({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: JSON.stringify(toolResult),
                        name: tc.function.name,
                    });

                    if (toolResult?.code === "TRANSLATION_BLOCKED_BY_INTENT") {
                        bus?.emit_status("assistant", "error", toolResult?.error || "Translation blocked by intent policy");
                        return;
                    }
                }
                
                // Canvas file drafted — run one final LLM turn to stream a brief summary reply
                if (drewDraftFile) {
                    bus?.emit_status(this.id, "done", "Drafting complete");
                    // Inject a lightweight instruction so the LLM wraps up with a natural
                    // conversational summary rather than going silent after the canvas.
                    messages.push({
                        role: "user",
                        content: buildCanvasReadyReplyPrompt()
                    });
                    try {
                        await chatCompletionStream(
                            opts.model,
                            messages,
                            [], // no tools for summary turn
                            512,
                            (text) => { bus?.emit_reply_chunk(text); },
                            0,
                            { geminiFileRefs: opts.promptContext?.geminiFileRefs }
                        );
                    } catch {
                        // Summary is best-effort — don't let it break the main flow
                    }
                    break;
                }
            } else {
                // Unexpected finish_reason, terminate loop
                break;
            }
        }

        let currentOutput: any = {
            status: "processed",
            iterations,
            content: lastMessage.content,
            raw: lastMessage,
        };

        // 6. Post-process middleware
        for (const mw of this.middlewares) {
            if (mw.postProcess) {
                currentOutput = await mw.postProcess(context, currentOutput);
            }
        }

        return currentOutput;
    }
}
