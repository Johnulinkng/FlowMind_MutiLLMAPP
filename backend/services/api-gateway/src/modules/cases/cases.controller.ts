import { Controller, Get, Post, Put, Delete, Patch, Body, Param, Req, Res, ForbiddenException } from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { AuthService } from "../auth/auth.service";
import { CasesService } from "./cases.service";
import { DocumentsService } from "./documents.service";
import { ExportService } from "./export.service";
import { TranslationJobsService } from "./translation-jobs.service";

@Controller("api/v1")
export class CasesController {
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly exportService: ExportService,
        private readonly translationJobsService: TranslationJobsService
    ) { }

    @Post("cases")
    async createCase(@Req() request: FastifyRequest, @Body() body: { title: string }) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.createCase(user.orgId, user.id, body.title);
    }

    @Patch("cases/:caseId/title")
    async updateCaseTitle(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { title: string }
    ) {
        const user = await this.authService.requireAuth(request);
        await this.casesService.updateCase(caseId, user.orgId, user.id, body.title);
        return { ok: true };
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

    @Patch("sessions/:sessionId/title")
    async updateSessionTitle(
        @Req() request: FastifyRequest,
        @Param("sessionId") sessionId: string,
        @Body() body: { title: string }
    ) {
        const user = await this.authService.requireAuth(request);
        await this.casesService.updateSessionTitle(sessionId, user.id, body.title);
        return { ok: true };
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
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        } else if (caseId.startsWith("session_")) {
            await this.casesService.getSession(caseId, user.id);
        }
        return this.documentsService.listDocuments(caseId, user.id);
    }

    @Delete("cases/:caseId/documents/:docId")
    async deleteDocument(@Req() request: FastifyRequest, @Param("caseId") caseId: string, @Param("docId") docId: string) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        } else if (caseId.startsWith("session_")) {
            await this.casesService.getSession(caseId, user.id);
        }
        return this.documentsService.deleteDocument(caseId, user.id, docId);
    }

    @Patch("cases/:caseId/documents/:docId/status")
    async updateDocumentStatus(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Param("docId") docId: string,
        @Body() body: { reviewStatus: string }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        } else if (caseId.startsWith("session_")) {
            await this.casesService.getSession(caseId, user.id);
        }
        return this.documentsService.updateDocumentStatus(caseId, user.id, docId, body.reviewStatus);
    }

    @Get("cases/:caseId/translations")
    async listTranslations(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.documentsService.listTranslations(caseId, user.id);
    }

    @Put("cases/:caseId/translations")
    async saveTranslations(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { sections: { id: string; target: string }[] }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.documentsService.saveTranslations(caseId, user.id, body.sections || []);
    }

    @Post("cases/:caseId/translation-jobs")
    async createTranslationJob(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { docId: string; sourceLang?: "auto" | "zh" | "en"; targetLang?: "zh" | "en" }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.translationJobsService.createTranslationJob({
            caseId,
            docId: body.docId,
            sourceLang: body.sourceLang,
            targetLang: body.targetLang,
            lawyerId: user.id,
            orgId: user.orgId,
        });
    }

    @Get("cases/:caseId/translation-jobs/:jobId")
    async getTranslationJob(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Param("jobId") jobId: string
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.translationJobsService.getTranslationJob(caseId, jobId, user.id);
    }

    @Post("cases/:caseId/translation-jobs/:jobId/resume")
    async resumeTranslationJob(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Param("jobId") jobId: string
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        return this.translationJobsService.resumeTranslationJob(caseId, jobId, user.id);
    }

    @Get("cases/:caseId/translation-jobs/:jobId/stream")
    async streamTranslationJob(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Param("caseId") caseId: string,
        @Param("jobId") jobId: string
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }

        reply.raw.setHeader("Content-Type", "text/event-stream");
        reply.raw.setHeader("Cache-Control", "no-cache");
        reply.raw.setHeader("Connection", "keep-alive");
        reply.raw.flushHeaders?.();

        const write = (event: { type: string; data: any }) => {
            try {
                reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
                if (event.type === "done") {
                    reply.raw.end();
                }
            } catch {
                // disconnected
            }
        };

        try {
            const snapshot = await this.translationJobsService.buildSnapshotEvents(caseId, jobId, user.id);
            for (const event of snapshot) write(event);
            if (snapshot.some((event) => event.type === "done")) return;
        } catch (err: any) {
            write({ type: "translation_failed", data: { reason: err?.message || "Failed to load job snapshot", failedSegmentIds: [] } });
            write({ type: "done", data: {} });
            return;
        }

        const unsubscribe = this.translationJobsService.subscribe(jobId, write);
        reply.raw.on("close", () => {
            unsubscribe();
            if (!reply.raw.writableEnded) {
                reply.raw.end();
            }
        });
    }

    @Post("cases/:caseId/export/docx")
    async exportDocx(
        @Req() request: FastifyRequest, 
        @Res() reply: FastifyReply,
        @Param("caseId") caseId: string, 
        @Body() body: { draftContent: string }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        
        const buffer = await this.exportService.exportDocx(caseId, body.draftContent);
        
        reply
            .header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
            .header('Content-Disposition', 'attachment')
            .send(buffer);
    }

    @Post("cases/:caseId/export/pdf")
    async exportPdf(
        @Req() request: FastifyRequest,
        @Res() reply: FastifyReply,
        @Param("caseId") caseId: string,
        @Body() body: { draftContent: string }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }

        const buffer = await this.exportService.exportPdf(caseId, body.draftContent);

        reply
            .header('Content-Type', 'application/pdf')
            .header('Content-Disposition', 'attachment')
            .send(buffer);
    }

    // INTERNAL endpoint for the AI Agent Orchestrator to fetch documents attached in context
    @Get("internal/documents/:docId/text")
    async getDocumentText(@Req() request: FastifyRequest, @Param("docId") docId: string) {
        const user = await this.authService.requireAuth(request);
        const doc = await this.documentsService.getDocumentRecord(docId);
        if (doc.lawyerId !== user.id) {
            throw new ForbiddenException("You do not have access to this document");
        }
        const text = await this.documentsService.getDocumentText(docId);
        return { text };
    }
}
