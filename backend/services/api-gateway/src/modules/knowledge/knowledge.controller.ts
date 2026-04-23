import { Controller, Get, Query, Req, HttpException, HttpStatus, Body, Post } from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import { AgentClientService } from "../agent/agent.service";
import { StoreService } from "../storage/store.service";
import { DocumentsService } from "../cases/documents.service";
import type { FastifyRequest } from "fastify";

@Controller("api/v1/knowledge")
export class KnowledgeController {
    constructor(
        private readonly authService: AuthService,
        private readonly agentService: AgentClientService,
        private readonly store: StoreService,
        private readonly documentsService: DocumentsService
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

    /**
     * Lists all documents the current user uploaded (across all their cases).
     * These are the files indexed in cases_collection — strictly isolated by lawyerId.
     */
    @Get("case-files")
    async listCaseFiles(@Req() request: FastifyRequest) {
        const user = await this.authService.requireAuth(request);
        const docs = await this.store.documents
            .find({ lawyerId: user.id })
            .sort({ uploadedAt: -1 })
            .toArray();

        return docs.map(d => ({
            id: d.id,
            caseId: d.caseId,
            filename: d.filename,
            type: d.type,
            parseStatus: d.parseStatus,
            sizeBytes: d.sizeBytes,
            uploadedAt: d.uploadedAt,
        }));
    }

    /**
     * Upload a document directly to a shared knowledge library (cases / patents).
     * Uses caseId = "kb_{collection}_{userId}" for org-level scoping.
     * body: { collection: "cases" | "patents", filename: string, base64Content: string }
     */
    @Post("upload")
    async uploadToLibrary(
        @Req() request: FastifyRequest,
        @Body() body: { collection: string; filename: string; base64Content: string }
    ) {
        const user = await this.authService.requireAuth(request);
        const allowed = ["cases", "patents"];
        if (!allowed.includes(body.collection)) {
            throw new HttpException("collection must be 'cases' or 'patents'", HttpStatus.BAD_REQUEST);
        }
        // Namespace: kb_{collection}_{orgId} so org members share the library
        const kbCaseId = `kb_${body.collection}_${user.orgId}`;
        const doc = await this.documentsService.uploadDocumentBase64(
            kbCaseId,
            user.id,
            body.filename,
            body.base64Content,
            "vectorize"
        );
        return { ok: true, doc };
    }
}
