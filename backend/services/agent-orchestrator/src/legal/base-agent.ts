import type { Middleware, AgentContext } from "./middleware";
import type { Tool } from "./tools";

export class DeepAgent {
    constructor(
        public readonly id: string,
        private readonly middlewares: Middleware[],
        private readonly tools: Tool[]
    ) { }

    async run(context: AgentContext, input: any) {
        let currentInput = input;

        // Run Pre-Process
        for (const middleware of this.middlewares) {
            if (middleware.preProcess) {
                currentInput = await middleware.preProcess(context, currentInput);
            }
        }

        // Core execution logic goes here (LLM routing, Tool calling)
        const result = { status: "processed", raw: currentInput };

        let currentOutput = result;
        // Run Post-Process
        for (const middleware of this.middlewares) {
            if (middleware.postProcess) {
                currentOutput = await middleware.postProcess(context, currentOutput);
            }
        }

        return currentOutput;
    }
}
