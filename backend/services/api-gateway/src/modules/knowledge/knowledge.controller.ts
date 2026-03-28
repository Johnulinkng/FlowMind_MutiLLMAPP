import { Controller, Get, Query, Req, HttpException, HttpStatus } from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import { AgentClientService } from "../agent/agent.service";
import type { FastifyRequest } from "fastify";

@Controller("api/v1/knowledge")
export class KnowledgeController {
    constructor(
        private readonly authService: AuthService,
        private readonly agentService: AgentClientService
    ) {}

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
            const res = await this.agentService.searchVectorDb(q, collection);
            if (res.error) throw new Error(res.error);
            return res;
        } catch (err: any) {
            throw new HttpException(`RAG search failed: ${err.message}`, HttpStatus.BAD_GATEWAY);
        }
    }

    @Get("health")
    async health(@Req() request: FastifyRequest) {
        await this.authService.requireAuth(request);
        try {
            return await this.agentService.getVectorDbHealth();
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
