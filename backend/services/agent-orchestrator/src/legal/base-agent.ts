import type { Middleware, AgentContext } from "./middleware";
import type { Tool } from "./tools";
import { chatCompletionStream, type LLMMessage, type LLMTool } from "./llm/client";
import { getBus } from "./stream/agent-bus";
import { globalVFS } from "./middleware/filesystem";
import { buildCanvasReadyReplyPrompt, type PromptContext } from "./prompts";

export interface AgentRunOptions {
    model: string;
    systemPrompt: string;
    maxIterations?: number;
    promptContext?: PromptContext;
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

        // 2. Build initial message list
        const messages: LLMMessage[] = [
            { role: "system", content: opts.systemPrompt },
            { role: "user", content: Array.isArray(currentInput) ? currentInput : (typeof currentInput === "string" ? currentInput : JSON.stringify(currentInput)) },
        ];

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
            } else if (t.name === "write_file") {
                properties.path = { type: "string", description: "File path in the virtual filesystem." };
                properties.content = { type: "string", description: "File content to write." };
                required.push("path", "content");
            } else if (t.name === "write_canvas_artifacts") {
                properties.intent = { type: "string", description: "Canvas intent, for example document_drafting, oa_drafting, patent_analysis, or legal_opinion." };
                properties.artifacts = {
                    type: "array",
                    description: "Structured documents to render in the canvas. The model decides the number and titles.",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string" },
                            title: { type: "string" },
                            kind: { type: "string" },
                            content: { type: "string" },
                        },
                        required: ["title", "content"],
                    },
                };
                required.push("artifacts");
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
                opts.model, messages, toolSchemas, 8192,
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

            if (choice.finish_reason === "stop") {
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

                    // Mark translation mode when translate_document tool is invoked
                    // and eagerly fetch + emit source document text so the left
                    // comparison pane populates before streaming begins.
                    if (toolFnName === "translate_document") {
                        isTranslationMode = true;
                        
                        // Scan both the current message and the conversation history for the document text or URI
                        let foundText = "";
                        let foundDocId = "";
                        
                        // 1. Scan current finalQuery messages directly
                        for (const m of messages) {
                            const contentStr = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
                            const attachmentMatch = contentStr.match(/\[附件文档:[^\]]*\]\n([\s\S]+?)(?=\n\n\[|$)/);
                            if (attachmentMatch) foundText = attachmentMatch[1]?.trim() || "";
                            
                            if (!foundDocId) {
                                const storageMatch = contentStr.match(/storage:\/\/[^\s\n]+?\/([a-z0-9_-]+)/i);
                                if (storageMatch) foundDocId = storageMatch[1] || "";
                            }
                        }

                        // 2. Scan conversationHistory if available
                        if (!foundText && !foundDocId && opts.promptContext?.conversationHistory) {
                            const histMatch = opts.promptContext.conversationHistory.match(/storage:\/\/[^\s\n]+?\/([a-z0-9_-]+)/i);
                            if (histMatch) foundDocId = histMatch[1] || "";
                        }
                        
                        if (foundText && foundText.length > 50) {
                            // Write into shared VFS so translate_document can read it,
                            // and let VFS emit the same vfs_update event to frontend.
                            globalVFS.write("source.txt", foundText);
                            console.log(`[BaseAgent] Emitted source.txt early from inline block (${foundText.length} chars)`);
                        } else if (foundDocId) {
                            console.log(`[BaseAgent] Extracting text for translation from docId: ${foundDocId}`);
                            const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
                            try {
                                const res = await fetch(`${API_GATEWAY_URL}/api/v1/internal/documents/${foundDocId}/text?parseMode=default`);
                                if (res.ok) {
                                    const data = await res.json();
                                    if (data?.text) {
                                        globalVFS.write("source.txt", data.text.trim());
                                        console.log(`[BaseAgent] Emitted source.txt from REST API (${data.text.length} chars)`);
                                    }
                                } else {
                                    console.error(`[BaseAgent] Failed to fetch source: ${res.status}`);
                                }
                            } catch (err: any) {
                                console.error(`[BaseAgent] Failed to fetch source:`, err.message);
                            }
                        } else {
                            console.log(`[BaseAgent] No document found in history to populate source.txt`);
                        }
                    }

                    bus?.emit_tool(toolFnName, "running", tc.function.arguments);
                    const startTime = Date.now();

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
                                throw parseError; // If heuristic fails, bubble up the original error
                            }
                        }

                        try {
                            // Inject threadId so tools can access the AgentBus for streaming
                            args.__threadId = context.threadId;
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
                                const normalizedArtifacts = artifacts
                                    .map((artifact: any, index: number) => ({
                                        id: String(artifact?.id || `artifact_${index + 1}`),
                                        title: String(artifact?.title || `文档 ${index + 1}`).trim(),
                                        kind: String(artifact?.kind || "document").trim(),
                                        content: String(artifact?.content || "").trim(),
                                    }))
                                    .filter((artifact: any) => artifact.title && artifact.content);
                                if (normalizedArtifacts.length > 0) {
                                    const artifactIntent = String(args.intent || "document_drafting").trim() || "document_drafting";
                                    const payload = JSON.stringify({ intent: artifactIntent, artifacts: normalizedArtifacts }, null, 2);
                                    bus?.emit_canvas_intent(artifactIntent);
                                    bus?.emit_vfs("canvas_artifacts.json", payload);
                                    drewDraftFile = true;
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
                                    // Use the flag set when translate_document was called OR fallback to user query keyword detection.
                                    let isTranslation = isTranslationMode;
                                    if (!isTranslation) {
                                        const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
                                        if (lastUserMsg) {
                                            const rawContent = typeof lastUserMsg.content === "string" ? lastUserMsg.content : JSON.stringify(lastUserMsg.content);
                                            if (rawContent.includes("翻译") || rawContent.toLowerCase().includes("translate") || rawContent.toLowerCase().includes("translation")) {
                                                isTranslation = true;
                                            }
                                        }
                                    }
                                    
                                    bus?.emit_canvas_intent(isTranslation ? "translation" : "document_drafting");
                                    drewDraftFile = true;

                                    // For translation: emit source doc text so the left pane is populated.
                                    if (isTranslation) {
                                        const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
                                        let sourceText = "";
                                        let gotRealDocText = false; // Track if we fetched actual doc text via API

                                        if (lastUserMsg) {
                                            const raw = lastUserMsg.content;
                                            // Extract text parts from multimodal content
                                            let rawText = "";
                                            if (Array.isArray(raw)) {
                                                rawText = raw.filter((p: any) => p.type === "text").map((p: any) => p.text || "").join("\n");
                                            } else if (typeof raw === "string") {
                                                if (raw.trim().startsWith("{")) {
                                                    try {
                                                        const parsed = JSON.parse(raw);
                                                        rawText = Object.values(parsed)
                                                            .filter((p: any) => p && p.type === "text")
                                                            .map((p: any) => p.text || "")
                                                            .join("\n");
                                                    } catch {
                                                        rawText = raw;
                                                    }
                                                } else {
                                                    rawText = raw;
                                                }
                                            }

                                            // Extract docId from storage:// reference
                                            const storageMatch = rawText.match(/storage:\/\/[^\/]+\/([^\s\n]+)/);
                                            const docId = storageMatch ? storageMatch[1] : null;

                                            // Priority 1: fetch actual document text from API Gateway
                                            if (docId) {
                                                try {
                                                    const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://api-gateway:4300";
                                                    const docRes = await fetch(`${API_GATEWAY_URL}/api/v1/internal/documents/${docId}/text?parseMode=default`);
                                                    if (docRes.ok) {
                                                        const docData = await docRes.json() as any;
                                                        if (docData.text && docData.text.trim().length > 50) {
                                                            sourceText = docData.text;
                                                            gotRealDocText = true;
                                                            console.log(`[BaseAgent] Fetched source doc text for ${docId}: ${sourceText.length} chars`);
                                                        }
                                                    }
                                                } catch (e) {
                                                    console.error(`[BaseAgent] Failed to fetch source text for docId: ${docId}`, e);
                                                }
                                            }

                                            // Priority 2: fallback to user message text — but ONLY if it looks like
                                            // substantial document content (>100 chars after stripping storage refs & labels)
                                            // Short texts like "请翻译附件..." are user instructions, not document content.
                                            if (!gotRealDocText) {
                                                const filteredText = rawText
                                                    .split("\n")
                                                    .filter((l: string) => !l.startsWith("storage://") && !l.startsWith("[附件文档]") && !l.startsWith("[Attached Documents]"))
                                                    .join("\n")
                                                    .trim();
                                                // Only use as source text if it's substantial content (not just the user's short instruction)
                                                if (filteredText.length > 100) {
                                                    sourceText = filteredText;
                                                }
                                            }
                                        }

                                        // Only emit source.txt if we have real document content
                                        if (sourceText && sourceText.trim().length > 50) {
                                            globalVFS.write("source.txt", sourceText);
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
                    
                    bus?.emit_tool(toolFnName, toolResult.error ? "error" : "success", undefined, Date.now() - startTime);

                    messages.push({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: JSON.stringify(toolResult),
                        name: tc.function.name,
                    });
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
