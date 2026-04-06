export interface AgentContext {
    threadId: string;
    workspaceId: string;
    agentId: string;
    orgId?: string;
}

export interface Middleware {
    name: string;
    preProcess?: (context: AgentContext, input: any) => Promise<any>;
    postProcess?: (context: AgentContext, output: any) => Promise<any>;
}

// Re-export FilesystemMiddleware from its dedicated module for convenience
export { FilesystemMiddleware } from "./filesystem";

export class TodoListMiddleware implements Middleware {
    name = "TodoListMiddleware";
    async preProcess(_context: AgentContext, input: any) {
        return input;
    }
}

export class SubAgentMiddleware implements Middleware {
    name = "SubAgentMiddleware";
    async postProcess(_context: AgentContext, output: any) {
        return output;
    }
}

export class SummarizationMiddleware implements Middleware {
    name = "SummarizationMiddleware";
    async postProcess(_context: AgentContext, output: any) {
        return output;
    }
}

export class SkillsMiddleware implements Middleware {
    name = "SkillsMiddleware";
    async preProcess(_context: AgentContext, input: any) {
        return input;
    }
}
