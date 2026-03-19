export interface AgentContext {
    threadId: string;
    workspaceId: string;
    agentId: string;
}

export interface Middleware {
    name: string;
    preProcess?: (context: AgentContext, input: any) => Promise<any>;
    postProcess?: (context: AgentContext, output: any) => Promise<any>;
}

export class TodoListMiddleware implements Middleware {
    name = "TodoListMiddleware";
    async preProcess(context: AgentContext, input: any) {
        // Inject current TODOS from context
        return input;
    }
}

export class FilesystemMiddleware implements Middleware {
    name = "FilesystemMiddleware";
    async preProcess(context: AgentContext, input: any) {
        // Mount virtual FS to context
        return input;
    }
}

export class SubAgentMiddleware implements Middleware {
    name = "SubAgentMiddleware";
    async postProcess(context: AgentContext, output: any) {
        // Handle subagent lifecycles
        return output;
    }
}

export class SummarizationMiddleware implements Middleware {
    name = "SummarizationMiddleware";
    async postProcess(context: AgentContext, output: any) {
        // Compress conversational history when context grows too large
        return output;
    }
}

export class SkillsMiddleware implements Middleware {
    name = "SkillsMiddleware";
    async preProcess(context: AgentContext, input: any) {
        // Inject reusable skills (e.g., patent templates)
        return input;
    }
}
