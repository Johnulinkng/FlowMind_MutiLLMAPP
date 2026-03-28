import { Controller, Get, Query, Req, HttpException, HttpStatus } from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import type { FastifyRequest } from "fastify";

@Controller("api/v1/knowledge")
export class KnowledgeController {
    private readonly orchestratorUrl: string;

    constructor(private readonly authService: AuthService) {
        this.orchestratorUrl = process.env.AGENT_ORCHESTRATOR_URL ?? "http://agent-orchestrator:3100";
    }

    @Get("search")
    async search(
        @Query("q") q: string,
        @Query("collection") collection: string = "laws",
        @Req() request: FastifyRequest
    ) {
        await this.authService.requireAuth(request);
        if (!q?.trim()) throw new HttpException("q is required", HttpStatus.BAD_REQUEST);

        const validCollections = ["laws", "cases", "patents"];
        if (!validCollections.includes(collection)) {
            throw new HttpException("Invalid collection. Use: laws | cases | patents", HttpStatus.BAD_REQUEST);
        }

        try {
            const url = `${this.orchestratorUrl}/internal/rag/search?q=${encodeURIComponent(q)}&collection=${collection}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
            if (!res.ok) throw new Error(`Orchestrator search returned ${res.status}`);
            return res.json();
        } catch (err: any) {
            throw new HttpException(`RAG search failed: ${err.message}`, HttpStatus.BAD_GATEWAY);
        }
    }

    @Get("health")
    async health(@Req() request: FastifyRequest) {
        await this.authService.requireAuth(request);
        try {
            const url = `${this.orchestratorUrl}/internal/rag/health`;
            const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
            if (!res.ok) throw new Error(`Orchestrator health returned ${res.status}`);
            return res.json();
        } catch (err: any) {
            // Return degraded status instead of error so the UI can render it
            return {
                status: "degraded",
                collections: {
                    laws: { status: "unreachable", docCount: 0 },
                    cases: { status: "unreachable", docCount: 0 },
                    patents: { status: "unreachable", docCount: 0 },
                },
                error: err.message,
            };
        }
    }
}
