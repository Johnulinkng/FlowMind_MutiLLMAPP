import type { FastifyReply, FastifyRequest } from "fastify";
import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import * as crypto from "node:crypto";

import { AuthService } from "../auth/auth.service";
import { createBus, destroyBus } from "../../../../../../../agent-orchestrator/src/legal/stream/agent-bus";
import { runLegalStream } from "../../../../../../../agent-orchestrator/src/legal/stream/legal-stream";

/**
 * Legal Agent SSE Controller
 *
 * GET /api/v1/legal/stream?q=<user query>
 *
 * Opens a Server-Sent Events stream and runs the full Agent chain:
 *   Supervisor -> Researcher -> Drafter
 *
 * Event types:
 *   agent_status | tool_execution | vfs_update | content_chunk | done
 */
@Controller("api/v1/legal")
export class LegalStreamController {
    constructor(private readonly authService: AuthService) { }

    @Get("stream")
    async stream(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Query("q") query: string
    ) {
        await this.authService.requireUser(request);

        if (!query?.trim()) {
            return reply.status(400).send({ error: "Query parameter 'q' is required." });
        }

        const threadId = `thread_${crypto.randomUUID().replace(/-/g, "")}`;

        // SSE headers
        reply.raw.setHeader("Content-Type", "text/event-stream");
        reply.raw.setHeader("Cache-Control", "no-cache");
        reply.raw.setHeader("Connection", "keep-alive");
        reply.raw.setHeader("X-Thread-Id", threadId);
        reply.raw.flushHeaders?.();

        const write = (event: { type: string; data: any }) => {
            try {
                reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
            } catch {
                // Client disconnected
            }
        };

        // Create and subscribe to the bus BEFORE runLegalStream so events are captured
        const bus = createBus(threadId);
        bus.on("event", write);

        try {
            await runLegalStream(threadId, query.trim());
        } catch (err: any) {
            write({ type: "agent_status", data: { agent: "system", status: "error", message: err.message } });
            write({ type: "done", data: {} });
        } finally {
            bus.removeAllListeners();
            destroyBus(threadId);
            reply.raw.end();
        }
    }
}
