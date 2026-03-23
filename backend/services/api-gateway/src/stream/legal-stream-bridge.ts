import { createBus, destroyBus } from "./agent-bus";

/**
 * legal-stream.ts (api-gateway side)
 *
 * This module is responsible for importing the agent orchestration functions
 * and piping their SSE events into the bus created by the SSE controller.
 *
 * We use dynamic require() because the agent-orchestrator runs as a separate
 * Node process in production. In development (same tsconfig bundle), we call
 * via HTTP. For now, we call via direct function import since Docker puts
 * them in the same image.
 *
 * NOTE: The agent-orchestrator TypeScript files are compiled alongside this
 * service in the Dockerfile (npm ci at monorepo root). The runtime import
 * works at Node level even if the TS compiler only sees src/.
 */

export async function runLegalStreamFromGateway(
    threadId: string,
    userQuery: string,
    promptContext?: { conversationHistory?: string; userPreferences?: string }
): Promise<void> {
    // Dynamic import resolves at node runtime regardless of TS rootDir
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - cross-service import resolves at Node runtime via monorepo node_modules
    const { runLegalStream } = await import(
        "../../agent-orchestrator/src/legal/stream/legal-stream"
    );
    await runLegalStream(threadId, userQuery, promptContext);
}

export { createBus, destroyBus } from "./agent-bus";
