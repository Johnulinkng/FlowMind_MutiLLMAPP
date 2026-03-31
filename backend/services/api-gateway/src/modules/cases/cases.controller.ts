import { Controller, Get, Post, Body, Param, Req, ForbiddenException } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { AuthService } from "../auth/auth.service";
import { CasesService } from "./cases.service";
import { DocumentsService } from "./documents.service";

@Controller("api/v1")
export class CasesController {
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService
    ) { }

    @Post("cases")
    async createCase(@Req() request: FastifyRequest, @Body() body: { title: string }) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.createCase(user.orgId, user.id, body.title);
    }

    @Get("cases")
    async listCases(@Req() request: FastifyRequest) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.listCases(user.orgId, user.id);
    }

    @Get("cases/:caseId")
    async getCase(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.getCase(caseId, user.orgId, user.id);
    }

    @Post("cases/:caseId/sessions")
    async createSession(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { title: string }
    ) {
        const user = await this.authService.requireAuth(request);
        // Ownership check
        await this.casesService.getCase(caseId, user.orgId, user.id);
        return this.casesService.createSession(caseId, user.id, body.title);
    }

    @Get("cases/:caseId/sessions")
    async listSessions(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        await this.casesService.getCase(caseId, user.orgId, user.id); // Check access
        return this.casesService.listSessions(caseId, user.id);
    }

    @Get("sessions")
    async listAllSessions(@Req() request: FastifyRequest) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.listAllSessions(user.id);
    }

    @Get("sessions/:sessionId/messages")
    async getMessages(@Req() request: FastifyRequest, @Param("sessionId") sessionId: string) {
        const user = await this.authService.requireAuth(request);
        await this.casesService.getSession(sessionId, user.id); // Access check
        return this.casesService.getMessages(sessionId);
    }

    // --- Documents ---

    @Post("cases/:caseId/documents")
    async uploadDocument(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { filename: string; base64Content: string }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.documentsService.uploadDocumentBase64(caseId, user.id, body.filename, body.base64Content);
    }

    @Get("cases/:caseId/documents")
    async listDocuments(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        // Ownership check inside DocumentsService or here
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.documentsService.listDocuments(caseId, user.id);
    }

    @Get("cases/:caseId/translations")
    async listTranslations(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.documentsService.listTranslations(caseId, user.id);
    }

    // INTERNAL endpoint for the AI Agent Orchestrator to fetch documents attached in context
    @Get("internal/documents/:docId/text")
    async getDocumentText(@Param("docId") docId: string) {
        // Simple security check can be added if needed, but since it's internal we just return text
        const text = await this.documentsService.getDocumentText(docId);
        return { text };
    }
}

