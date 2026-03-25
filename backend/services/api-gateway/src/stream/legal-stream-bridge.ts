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
    // We use a Function constructor trick to completely hide this dynamic import
    // from TypeScript (`tsc`). If TS sees the string literal path, it tries to parse
    // the target file, which fails because it's outside api-gateway/tsconfig.json's rootDir.
    const importDynamic = new Function("modulePath", "return import(modulePath)");
    const { runLegalStream } = await importDynamic(
        "../../agent-orchestrator/src/legal/stream/legal-stream"
    );
    await runLegalStream(threadId, userQuery, promptContext);
}

export { createBus, destroyBus } from "./agent-bus";
