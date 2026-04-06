import type { Middleware, AgentContext } from "./middleware";
import type { Tool } from "./tools";
import { chatCompletion, type LLMMessage, type LLMTool } from "./llm/client";
import { getBus } from "./stream/agent-bus";

export interface AgentRunOptions {
    model: string;
    systemPrompt: string;
    maxIterations?: number;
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
            
            if (t.name.startsWith("search_")) {
                properties.query = { type: "string", description: "The search query to search for." };
            } else if (t.name === "read_file") {
                properties.path = { type: "string", description: "File path or storage URI (e.g. storage://...) to read." };
            } else if (t.name === "write_file") {
                properties.path = { type: "string", description: "File path in the virtual filesystem." };
                properties.content = { type: "string", description: "File content to write." };
            } else if (t.name === "write_todos") {
                properties.todos = { type: "array", items: { type: "string" }, description: "TODO list items." };
            } else if (t.name === "generate_oa_reply") {
                properties.caseId = { type: "string", description: "The case ID." };
                properties.strategy = { type: "string", description: "The rebuttal strategy." };
            } else if (t.name === "translate_document") {
                properties.orgId = { type: "string", description: "The org ID." };
                properties.documentId = { type: "string", description: "Document ID to translate." };
                properties.srcLang = { type: "string", description: "Source language (e.g. zh)." };
                properties.tgtLang = { type: "string", description: "Target language (e.g. en)." };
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
                        properties: properties,
                        required: Object.keys(properties)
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

            const response = await chatCompletion(opts.model, messages, toolSchemas);
            const choice = response.choices[0];
            if (!choice) break;

            lastMessage = choice.message;

            // Append the assistant's reply to history
            messages.push(lastMessage);

            if (choice.finish_reason === "stop") {
                if (didEmitStatus) {
                    bus?.emit_status(this.id, "done", `Response complete`);
                }
                // If the agent wrote a draft to canvas, suppress the final LLM message
                // from appearing in the chat window (it would duplicate canvas content).
                // The chat-column handles __DRAFT_READY__ card display instead.
                if (!drewDraftFile) {
                    let replyText = "";
                    if (typeof lastMessage.content === "string") {
                        replyText = lastMessage.content;
                    } else if (Array.isArray(lastMessage.content)) {
                        replyText = lastMessage.content
                            .filter((p: any) => p.type === "text")
                            .map((p: any) => p.text ?? "")
                            .join("");
                    }
                    if (replyText.trim()) {
                        const chunkSize = 60;
                        for (let i = 0; i < replyText.length; i += chunkSize) {
                            bus?.emit_reply_chunk(replyText.slice(i, i + chunkSize));
                        }
                    }
                }
                break;
            }

            if (choice.finish_reason === "tool_calls" && lastMessage.tool_calls) {
                if (iterations === 1) {
                    // Late emit the first step if we just decided to use tools
                    bus?.emit_status("supervisor", "start", `Analyzing intent...`);
                    didEmitStatus = true;
                }
                // Execute each tool call in sequence and feed results back
                for (const tc of lastMessage.tool_calls) {
                    const toolFn = toolMap.get(tc.function.name);
                    let toolResult: any;
                    
                    bus?.emit_tool(tc.function.name, "running", tc.function.arguments);
                    const startTime = Date.now();

                    if (toolFn) {
                        try {
                            const args = JSON.parse(tc.function.arguments || "{}");
                            toolResult = await toolFn.execute(args);
                            
                            // Emit VFS update so frontend can access all written files
                            if (tc.function.name === "write_file") {
                                bus?.emit_vfs(args.path, args.content);
                                // Only stream chunk events for draft.txt — this drives
                                // the canvas typewriter animation. Add 8ms delay between
                                // chunks so the animation is visible rather than instant.
                                if (args.path === "draft.txt") {
                                    // Signal frontend to open canvas before streaming chunks
                                    bus?.emit_canvas_intent("document_drafting");
                                    drewDraftFile = true;
                                    const chunkSize = 40;
                                    for (let i = 0; i < args.content.length; i += chunkSize) {
                                        bus?.emit_chunk(args.content.slice(i, i + chunkSize));
                                        await new Promise<void>(resolve => setTimeout(resolve, 8));
                                    }
                                }
                            }
                        } catch (e: any) {
                            toolResult = { error: `Tool execution failed: ${e.message}` };
                        }
                    } else {
                        toolResult = { error: `Unknown tool: ${tc.function.name}` };
                    }
                    
                    bus?.emit_tool(tc.function.name, toolResult.error ? "error" : "success", undefined, Date.now() - startTime);

                    messages.push({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: JSON.stringify(toolResult),
                        name: tc.function.name,
                    });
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
