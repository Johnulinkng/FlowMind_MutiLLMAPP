import { Controller, Get, Post, Put, Delete, Patch, Body, Param, Query, Req, Res, ForbiddenException } from "@nestjs/common";
import type { FastifyRequest, FastifyReply } from "fastify";
import { AuthService } from "../auth/auth.service";
import { CasesService } from "./cases.service";
import { DocumentsService } from "./documents.service";
import {
    ExportService,
    type PatentOfficeExportFormat,
    type TranslationLayoutExportOptions,
} from "./export.service";
import { ArchiveImportService } from "./archive-import.service";
import { isUserOwnedUnfiledCollection } from "./document-case-scope";

@Controller("api/v1")
export class CasesController {
    constructor(
        private readonly authService: AuthService,
        private readonly casesService: CasesService,
        private readonly documentsService: DocumentsService,
        private readonly exportService: ExportService,
        private readonly archiveImportService: ArchiveImportService
    ) { }

    private async resolveTranslationLayoutExportOptions(
        lawyerId: string,
        body: {
            translationLayoutDocId?: string;
            translationTargets?: Record<string, string>;
            translationBlockTargets?: Record<string, string>;
        },
    ): Promise<TranslationLayoutExportOptions> {
        const docId = String(body.translationLayoutDocId || "").trim();
        if (!docId) return {};
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== lawyerId) throw new ForbiddenException("Document access denied");
        const translationTargets = Object.fromEntries(
            Object.entries(body.translationTargets || {})
                .filter(([segmentId, target]) => segmentId.trim().length > 0 && typeof target === "string")
                .map(([segmentId, target]) => [segmentId, target]),
        );
        const translationBlockTargets = this.sanitizeTranslationTargets(body.translationBlockTargets);
        return { translationLayoutDocId: docId, translationTargets, translationBlockTargets };
    }

    @Post("cases")
    async createCase(@Req() request: FastifyRequest, @Body() body: { title: string; titleSource?: "placeholder" | "user" }) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.createCase(user.orgId, user.id, body.title, body.titleSource === "placeholder" ? "placeholder" : "user");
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
        @Body() body: Record<string, string | null>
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
        return this.casesService.createSession(caseId, user.id, body.title, undefined, "user");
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

    @Get("sessions/:sessionId/canvas/:messageId")
    async getCanvasPayload(
        @Req() request: FastifyRequest,
        @Param("sessionId") sessionId: string,
        @Param("messageId") messageId: string,
    ) {
        const user = await this.authService.requireAuth(request);
        await this.casesService.getSession(sessionId, user.id);
        return this.casesService.getCanvasPayload(sessionId, messageId);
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
        @Body() body: { filename: string; base64Content: string; intent?: "vectorize" | "agent_read"; autoArchive?: boolean }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.documentsService.uploadDocumentBase64(
            caseId,
            user.id,
            body.filename,
            body.base64Content,
            body.intent ?? "agent_read",
            { autoArchive: body.autoArchive === true },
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

    @Get("cases/:caseId/artifacts")
    async listCaseArtifacts(@Req() request: FastifyRequest, @Param("caseId") caseId: string) {
        const user = await this.authService.requireAuth(request);
        return this.casesService.listCaseArtifacts(caseId, user.orgId, user.id);
    }

    @Post("cases/:caseId/archive-imports")
    async createArchiveImport(
        @Req() request: FastifyRequest,
        @Param("caseId") caseId: string,
        @Body() body: { filename: string; base64Content: string; autoArchive?: boolean }
    ) {
        const user = await this.authService.requireAuth(request);
        if (body.autoArchive !== true) await this.casesService.getCase(caseId, user.orgId, user.id);
        return this.archiveImportService.createImport(caseId, user.id, body.filename, body.base64Content, body.autoArchive === true);
    }

    @Post("archive-imports/:importId/unlock")
    async unlockArchiveImport(
        @Req() request: FastifyRequest,
        @Param("importId") importId: string,
        @Body() body: { password: string }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.archiveImportService.unlockImport(importId, user.id, body.password);
    }

    @Delete("archive-imports/:importId")
    async cancelArchiveImport(@Req() request: FastifyRequest, @Param("importId") importId: string) {
        const user = await this.authService.requireAuth(request);
        return this.archiveImportService.cancelImport(importId, user.id);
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
        const isOwnUnfiledCollection = isUserOwnedUnfiledCollection(caseId, user.id);
        if (!isOwnUnfiledCollection && !caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        } else if (caseId.startsWith("session_")) {
            await this.casesService.getSession(caseId, user.id);
        }
        return this.documentsService.deleteDocument(caseId, user.id, docId);
    }

    @Delete("cases/:caseId/documents/:docId/case-link")
    async unlinkDocumentFromCase(@Req() request: FastifyRequest, @Param("caseId") caseId: string, @Param("docId") docId: string) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_") && !caseId.startsWith("session_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        } else if (caseId.startsWith("session_")) {
            await this.casesService.getSession(caseId, user.id);
        }
        return this.documentsService.unlinkDocumentFromCase(caseId, user.id, docId);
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
        @Body() body: {
            draftContent: string;
            patentOffice?: PatentOfficeExportFormat;
            translationLayoutDocId?: string;
            translationTargets?: Record<string, string>;
            translationBlockTargets?: Record<string, string>;
        }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }
        const translationOptions = await this.resolveTranslationLayoutExportOptions(user.id, body);
        const buffer = await this.exportService.exportDocx(caseId, body.draftContent, {
            patentOffice: body.patentOffice,
            ...translationOptions,
        });
        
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
        @Body() body: {
            draftContent: string;
            patentOffice?: PatentOfficeExportFormat;
            translationLayoutDocId?: string;
            translationTargets?: Record<string, string>;
            translationBlockTargets?: Record<string, string>;
        }
    ) {
        const user = await this.authService.requireAuth(request);
        if (!caseId.startsWith("temp_")) {
            await this.casesService.getCase(caseId, user.orgId, user.id);
        }

        const translationOptions = await this.resolveTranslationLayoutExportOptions(user.id, body);
        const buffer = await this.exportService.exportPdf(caseId, body.draftContent, {
            patentOffice: body.patentOffice,
            ...translationOptions,
        });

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
            parseMode === "exact" ? "exact" : "default",
            { allowCatalogPreview: parseMode !== "exact" }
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
        return this.sendDocumentRaw(document, reply, request.headers.range);
    }

    @Get("documents/:docId/pages/:pageNumber/image")
    async getOwnedDocumentPageImage(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Param("pageNumber") pageNumber: string,
        @Res() reply: FastifyReply,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        const imagePath = await this.documentsService.renderDocumentPageImage(docId, Number(pageNumber));
        const { createReadStream } = await import("fs");
        return reply
            .header("Content-Type", "image/png")
            .header("Cache-Control", "private, max-age=86400")
            .send(createReadStream(imagePath));
    }

    @Get("documents/:docId/pages/:pageNumber/blocks/:blockId/image")
    async getOwnedDocumentLayoutBlockImage(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Param("pageNumber") pageNumber: string,
        @Param("blockId") blockId: string,
        @Res() reply: FastifyReply,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        const imagePath = await this.documentsService.renderDocumentLayoutBlockImage(
            docId,
            Number(pageNumber),
            blockId,
        );
        const { createReadStream } = await import("fs");
        return reply
            .header("Content-Type", "image/png")
            .header("Cache-Control", "private, max-age=86400")
            .send(createReadStream(imagePath));
    }

    @Post("documents/:docId/pages/:pageNumber/blocks/:blockId/translated-image")
    async getOwnedTranslatedDocumentLayoutBlockImage(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Param("pageNumber") pageNumber: string,
        @Param("blockId") blockId: string,
        @Body() body: {
            translationTargets?: Record<string, string>;
            translationBlockTargets?: Record<string, string>;
        },
        @Res() reply: FastifyReply,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        const imagePath = await this.documentsService.renderTranslatedDocumentLayoutBlockImage(
            docId,
            Number(pageNumber),
            blockId,
            this.sanitizeTranslationTargets(body.translationTargets),
            this.sanitizeTranslationTargets(body.translationBlockTargets),
        );
        const { createReadStream } = await import("fs");
        return reply
            .header("Content-Type", "image/png")
            .header("Cache-Control", "private, no-store")
            .send(createReadStream(imagePath));
    }

    @Post("documents/:docId/pages/:pageNumber/translated-image")
    async getOwnedTranslatedDocumentLayoutPageImage(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Param("pageNumber") pageNumber: string,
        @Body() body: {
            translationTargets?: Record<string, string>;
            translationBlockTargets?: Record<string, string>;
        },
        @Res() reply: FastifyReply,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        const imagePath = await this.documentsService.renderTranslatedDocumentLayoutPageImage(
            docId,
            Number(pageNumber),
            this.sanitizeTranslationTargets(body.translationTargets),
            this.sanitizeTranslationTargets(body.translationBlockTargets),
        );
        const { createReadStream } = await import("fs");
        return reply
            .header("Content-Type", "image/png")
            .header("Cache-Control", "private, no-store")
            .send(createReadStream(imagePath));
    }

    @Get("documents/:docId/pages/:pageNumber/bands/:band/image")
    async getOwnedDocumentLayoutPageBandImage(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Param("pageNumber") pageNumber: string,
        @Param("band") band: string,
        @Res() reply: FastifyReply,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        if (band !== "header" && band !== "footer") {
            return reply.status(400).send({ message: "Unknown page band" });
        }
        const imagePath = await this.documentsService.renderDocumentLayoutPageBandImage(
            docId,
            Number(pageNumber),
            band,
        );
        const { createReadStream } = await import("fs");
        return reply
            .header("Content-Type", "image/png")
            .header("Cache-Control", "private, max-age=86400")
            .send(createReadStream(imagePath));
    }

    @Post("documents/:docId/catalog")
    async rebuildOwnedDocumentCatalog(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        await this.documentsService.queueDocumentCatalog(docId, true);
        return { id: docId, catalogStatus: "pending" };
    }

    private sanitizeTranslationTargets(
        targets: Record<string, string> | undefined,
    ): Record<string, string> {
        return Object.fromEntries(
            Object.entries(targets || {})
                .filter(([segmentId, target]) =>
                    segmentId.trim().length > 0
                    && typeof target === "string"
                    && target.length <= 20_000
                )
                .slice(0, 500),
        );
    }

    @Post("documents/:docId/deep-parse")
    async deepenOwnedDocument(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        await this.documentsService.queueDocumentProcessing(docId, "default", { indexForRag: true });
        return { id: docId, parseStatus: "processing", ragStatus: "pending", tier: "deep" };
    }

    @Post("documents/:docId/exact-parse")
    async rebuildOwnedDocumentExactText(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
    ) {
        const user = await this.authService.requireAuth(request);
        const document = await this.documentsService.getDocumentRecord(docId);
        if (document.lawyerId !== user.id) throw new ForbiddenException("Document access denied");
        await this.documentsService.rebuildExactDocumentText(docId);
        return { id: docId, parseStatus: "pending", parseMode: "exact" };
    }

    @Patch("documents/:docId/catalog-review")
    async reviewOwnedDocumentCatalog(
        @Req() request: FastifyRequest,
        @Param("docId") docId: string,
        @Body() body: {
            category?: string;
            summary?: string;
            notes?: string;
            caseFields?: Partial<Record<
                "caseNumber" | "caseTitle" | "applicant" | "inventor" | "patentAgency" | "patentAgent" | "filingDate" | "oaIssueDate" | "replyDeadline" | "examiner" | "examinationRound",
                string
            >>;
            additionalFields?: Array<{ label?: string; value?: string }>;
        }
    ) {
        const user = await this.authService.requireAuth(request);
        return this.documentsService.reviewDocumentCatalog(docId, user.id, body);
    }

    // INTERNAL endpoint for the AI Agent Orchestrator to fetch documents attached in context
    @Get("internal/documents/:docId/text")
    async getDocumentText(
        @Param("docId") docId: string,
        @Query("parseMode") parseMode: "default" | "exact" | undefined,
        @Query("wait") wait: string | undefined,
        @Res({ passthrough: true }) reply: FastifyReply
    ) {
        if (wait === "true") {
            const ensured = await this.documentsService.ensureDocumentText(docId, {
                parseMode: parseMode === "exact" ? "exact" : "default",
                maxWaitMs: 300_000,
                pollMs: 1_000,
                indexForRag: true,
            });
            return {
                ...ensured,
                parseStatus: "completed",
                ready: true,
                parseMode: parseMode === "exact" ? "exact" : "default",
                sourceParseMode: parseMode === "exact" ? "exact" : "default",
            };
        }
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
    async getDocumentRaw(@Req() request: FastifyRequest, @Param("docId") docId: string, @Res() reply: FastifyReply) {
        const doc = await this.documentsService.getDocumentRecord(docId);
        return this.sendDocumentRaw(doc, reply, request.headers.range);
    }

    private async sendDocumentRaw(
        doc: Awaited<ReturnType<DocumentsService["getDocumentRecord"]>>,
        reply: FastifyReply,
        rangeHeader?: string
    ) {
        const { createReadStream } = await import("fs");
        const { stat } = await import("fs/promises");
        const ext = require("path").extname(doc.filename).toLowerCase();
        const mimeTypes: Record<string, string> = {
            ".pdf": "application/pdf",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
            ".txt": "text/plain; charset=utf-8",
            ".md": "text/markdown; charset=utf-8",
            ".csv": "text/csv; charset=utf-8",
            ".xml": "application/xml; charset=utf-8",
            ".doc": "application/msword",
            ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        };
        const mimeType = mimeTypes[ext] || "application/octet-stream";
        const fileStat = await stat(doc.storagePath);
        const encodedFilename = encodeURIComponent(doc.filename);

        reply
            .header("Content-Type", mimeType)
            .header("Content-Disposition", `inline; filename="document${ext}"; filename*=UTF-8''${encodedFilename}`)
            .header("Accept-Ranges", "bytes");

        if (rangeHeader?.startsWith("bytes=")) {
            const rangeValue = rangeHeader.slice("bytes=".length);
            const [rawStart, rawEnd] = rangeValue.split("-", 2);
            let start: number;
            let end: number;

            if (rangeValue.includes(",") || rawEnd === undefined || fileStat.size === 0) {
                return reply.status(416).header("Content-Range", `bytes */${fileStat.size}`).send();
            }
            if (!rawStart) {
                const suffixLength = Number(rawEnd);
                start = Number.isInteger(suffixLength) && suffixLength > 0
                    ? Math.max(fileStat.size - suffixLength, 0)
                    : Number.NaN;
                end = fileStat.size - 1;
            } else {
                start = Number(rawStart);
                end = rawEnd ? Math.min(Number(rawEnd), fileStat.size - 1) : fileStat.size - 1;
            }

            if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < fileStat.size && start <= end) {
                reply
                    .status(206)
                    .header("Content-Range", `bytes ${start}-${end}/${fileStat.size}`)
                    .header("Content-Length", String(end - start + 1));
                return reply.send(createReadStream(doc.storagePath, { start, end }));
            }
            return reply.status(416).header("Content-Range", `bytes */${fileStat.size}`).send();
        }

        return reply.header("Content-Length", String(fileStat.size)).send(createReadStream(doc.storagePath));
    }
}
