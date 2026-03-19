export interface Tool {
    name: string;
    description: string;
    execute: (args: Record<string, any>) => Promise<any>;
}

export const write_todos: Tool = {
    name: "write_todos",
    description: "Generates or updates a TODO list to actively maintain task progress.",
    execute: async (args) => {
        // Implement TODO list updates
        return { status: "updated" };
    }
};

export const read_file: Tool = {
    name: "read_file",
    description: "Reads a file from the virtual filesystem.",
    execute: async (args) => {
        return { content: "mock file content" };
    }
};

export const write_file: Tool = {
    name: "write_file",
    description: "Writes a file to the virtual filesystem.",
    execute: async (args) => {
        return { status: "written" };
    }
};

export const execute_sandbox: Tool = {
    name: "execute",
    description: "Executes code in a sandbox (e.g. lightweight QuickJS sandbox or Python).",
    execute: async (args) => {
        return { result: "mock execution output" };
    }
};

export const task_subagent: Tool = {
    name: "task",
    description: "Wakes up a sub-agent and asynchronously collects results.",
    execute: async (args) => {
        return { taskId: "mock-task-id", status: "submitted" };
    }
};
