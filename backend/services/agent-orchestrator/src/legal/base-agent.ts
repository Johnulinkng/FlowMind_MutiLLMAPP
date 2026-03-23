import type { Middleware, AgentContext } from "./middleware";
import type { Tool } from "./tools";
import { chatCompletion, type LLMMessage, type LLMTool } from "./llm/client";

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
            { role: "user", content: JSON.stringify(currentInput) },
        ];

        // 3. Build tool schema for the LLM
        const toolSchemas: LLMTool[] = this.tools.map(t => ({
            type: "function",
            function: {
                name: t.name,
                description: t.description,
                parameters: {
                    type: "object",
                    properties: {
                        query: { type: "string", description: "The search query or content." },
                        path: { type: "string", description: "File path in the virtual filesystem." },
                        content: { type: "string", description: "File content to write." },
                        todos: { type: "array", items: { type: "string" }, description: "TODO list items." },
                    },
                },
            },
        }));

        // 4. Tool lookup map
        const toolMap = new Map(this.tools.map(t => [t.name, t]));

        // 5. Agentic loop
        const maxIterations = opts.maxIterations ?? 10;
        let iterations = 0;
        let lastMessage: LLMMessage = { role: "assistant", content: null };

        while (iterations < maxIterations) {
            iterations++;

            const response = await chatCompletion(opts.model, messages, toolSchemas);
            const choice = response.choices[0];
            if (!choice) break;

            lastMessage = choice.message;

            // Append the assistant's reply to history
            messages.push(lastMessage);

            if (choice.finish_reason === "stop") {
                break;
            }

            if (choice.finish_reason === "tool_calls" && lastMessage.tool_calls) {
                // Execute each tool call in sequence and feed results back
                for (const tc of lastMessage.tool_calls) {
                    const toolFn = toolMap.get(tc.function.name);
                    let toolResult: any;

                    if (toolFn) {
                        try {
                            const args = JSON.parse(tc.function.arguments || "{}");
                            toolResult = await toolFn.execute(args);
                        } catch (e: any) {
                            toolResult = { error: `Tool execution failed: ${e.message}` };
                        }
                    } else {
                        toolResult = { error: `Unknown tool: ${tc.function.name}` };
                    }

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
