import { Controller, Get, Post, Put, Delete, Patch, Body, Param, Query, Req, Res, ForbiddenException } from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { AuthService } from "../auth/auth.service";
import { CasesService } from "./cases.service";
import { DocumentsService } from "./documents.service";
import { ExportService, type PatentOfficeExportFormat } from "./export.service";

@Controller("api/v1")
export class CasesController {
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly exportService: ExportService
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

    @Patch("cases/:caseId/timeline")
    async updateCaseTimeline(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { filingDate?: string | null; oaIssueDate?: string | null }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.updateCaseTimeline(caseId, user.orgId, user.id, body);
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

    @Patch("sessions/:sessionId/canvas")
    async updateCanvasMessage(
        @Req() request: FastifyRequest,
        @Param("sessionId") sessionId: string,
        @Body() body: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        const user = await this.authService.requireAuth(request);
        const updated = await this.casesService.updateCanvasMessage(sessionId, user.id, {
            messageId: body.messageId,
            intent: body.intent,
            draft: body.draft,
            vfsFiles: body.vfsFiles && typeof body.vfsFiles === "object" ? body.vfsFiles : undefined,
        });
        return { ok: true, messageId: updated.id };
    }

    @Patch("internal/sessions/:sessionId/canvas")
    async updateCanvasMessageInternal(
        @Param("sessionId") sessionId: string,
        @Body() body: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        const updated = await this.casesService.updateCanvasMessageInternal(sessionId, {
            messageId: body.messageId,
            intent: body.intent,
            draft: body.draft,
            vfsFiles: body.vfsFiles && typeof body.vfsFiles === "object" ? body.vfsFiles : undefined,
        });
        return { ok: true, messageId: updated.id };
    }

    // --- Documents ---

    @Post("cases/:caseId/documents")
    async uploadDocument(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { filename: string; base64Content: string; intent?: "vectorize" | "agent_read" }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.documentsService.uploadDocumentBase64(
            caseId,
            user.id,
            body.filename,
            body.base64Content,
            body.intent ?? "agent_read"
        );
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

    @Get("documents")
    async listWorkspaceDocuments(@Req() request: FastifyRequest) {
        const user = await this.authService.requireAuth(request);
        return this.documentsService.listWorkspaceDocuments(user.id);
    }

    @Patch("documents/:docId/case")
    async linkDocumentToCase(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Body() body: { caseId: string }
    ) {
        const user = await this.authService.requireAuth(request);
        const caseId = String(body.caseId || "").trim();
        await this.casesService.getCase(caseId, user.orgId, user.id);
        return this.documentsService.linkDocumentToCase(docId, user.id, caseId);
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

    @Post("cases/:caseId/export/docx")
    async exportDocx(
        @Req() request: FastifyRequest, 
        @Res() reply: FastifyReply,
        @Param("caseId") caseId: string, 
        @Body() body: { draftContent: string; patentOffice?: PatentOfficeExportFormat }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        
        const buffer = await this.exportService.exportDocx(caseId, body.draftContent, { patentOffice: body.patentOffice });
        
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
        @Body() body: { draftContent: string; patentOffice?: PatentOfficeExportFormat }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }

        const buffer = await this.exportService.exportPdf(caseId, body.draftContent, { patentOffice: body.patentOffice });

        reply
            .header('Content-Type', 'application/pdf')
            .header('Content-Disposition', 'attachment')
            .send(buffer);
    }

    @Get("documents/:docId/text")
    async getOwnedDocumentText(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Query("parseMode") parseMode: "default" | "exact" | undefined,
        @Res({ passthrough: true }) reply: FastifyReply
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        const payload = await this.documentsService.getDocumentTextPayload(
            docId,
            parseMode === "exact" ? "exact" : "default"
        );
        if (!payload.ready) reply.status(202);
        return payload;
    }

    @Get("documents/:docId/raw")
    async getOwnedDocumentRaw(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Res() reply: FastifyReply
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        return this.sendDocumentRaw(document, reply);
    }

    // INTERNAL endpoint for the AI Agent Orchestrator to fetch documents attached in context
    @Get("internal/documents/:docId/text")
    async getDocumentText(
        @Param("docId") docId: string,
        @Query("parseMode") parseMode: "default" | "exact" | undefined,
        @Res({ passthrough: true }) reply: FastifyReply
    ) {
        const payload = await this.documentsService.getDocumentTextPayload(
            docId,
            parseMode === "exact" ? "exact" : "default"
        );
        if (!payload.ready) {
            reply.status(202);
        }
        return payload;
    }

    @Get("internal/documents/:docId/raw")
    async getDocumentRaw(@Param("docId") docId: string, @Res() reply: FastifyReply) {
        const doc = await this.documentsService.getDocumentRecord(docId);
        return this.sendDocumentRaw(doc, reply);
    }

    private async sendDocumentRaw(doc: Awaited<ReturnType<DocumentsService["getDocumentRecord"]>>, reply: FastifyReply) {
        const { createReadStream } = await import("fs");
        const ext = require("path").extname(doc.filename).toLowerCase();
        
        let mimeType = "application/octet-stream";
        if (ext === ".pdf") mimeType = "application/pdf";
        else if (ext === ".png") mimeType = "image/png";
        else if (ext === ".jpg" || ext === ".jpeg") mimeType = "image/jpeg";
        else if (ext === ".webp") mimeType = "image/webp";
        else if (ext === ".gif") mimeType = "image/gif";
        else if (ext === ".txt" || ext === ".md") mimeType = "text/plain";
        
        reply
            .header('Content-Type', mimeType)
            .header('Content-Disposition', `inline; filename="${encodeURIComponent(doc.filename)}"`)
            .send(createReadStream(doc.storagePath));
    }
}
