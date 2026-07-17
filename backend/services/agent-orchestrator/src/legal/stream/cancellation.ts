type CancellationState = { executionId?: string; cancelled: boolean };

const states = new Map<string, CancellationState>();

export function beginExecution(threadId: string, executionId?: string) {
    states.set(threadId, { executionId, cancelled: false });
}

export function cancelExecution(threadId: string, executionId?: string) {
    const current = states.get(threadId);
    if (!current) return false;
    if (executionId && current.executionId && executionId !== current.executionId) return false;
    current.cancelled = true;
    return true;
}

export function isExecutionCancelled(threadId: string, executionId?: string) {
    const current = states.get(threadId);
    if (!current) return false;
    if (executionId && current.executionId && executionId !== current.executionId) return false;
    return current.cancelled;
}

export function throwIfExecutionCancelled(threadId: string, executionId?: string) {
    if (!isExecutionCancelled(threadId, executionId)) return;
    const error = new Error("Workflow execution cancelled") as Error & { code?: string };
    error.code = "WORKFLOW_CANCELLED";
    throw error;
}

export function finishExecution(threadId: string, executionId?: string) {
    const current = states.get(threadId);
    if (!current) return;
    if (executionId && current.executionId && executionId !== current.executionId) return;
    states.delete(threadId);
}
