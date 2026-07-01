import { Injectable, NotFoundException, ForbiddenException } from "@nestjs/common";
import * as crypto from "node:crypto";
import { StoreService, type StoredCase, type StoredSession, type StoredMessage, type StoredUserPreference } from "../storage/store.service";

@Injectable()
export class CasesService {
    constructor(private readonly store: StoreService) { }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }

    private encodeCanvasFiles(files: Record<string, string>) {
        return Buffer.from(JSON.stringify(files), "utf8").toString("base64");
    }

    private decodeCanvasFiles(raw: string): Record<string, string> {
        try {
            const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
            return Object.fromEntries(
                Object.entries(parsed)
                    .filter((entry): entry is [string, string] => typeof entry[0] === "string" && typeof entry[1] === "string")
            );
        } catch {
            return {};
        }
    }

    private updateDraftReadyBlock(content: string, patch: { intent?: string; draft?: string; vfsFiles?: Record<string, string> }): string | null {
        const marker = "__DRAFT_READY__";
        const markerIndex = content.indexOf(marker);
        if (markerIndex < 0) return null;

        const before = content.slice(0, markerIndex).trimEnd();
        const lines = content.slice(markerIndex).split(/\r?\n/);
        let docIdLine = "";
        let currentIntent = "";
        let encodedVfs = "";

        for (const line of lines.slice(1)) {
            if (line.startsWith("__DOC_ID__:")) docIdLine = line.trim();
            else if (line.startsWith("__INTENT__:")) currentIntent = line.slice("__INTENT__:".length).trim();
            else if (line.startsWith("__VFS_FILES__:")) encodedVfs = line.slice("__VFS_FILES__:".length).trim();
            else if (line.trim() === "") break;
            else break;
        }

        const existingVfs = encodedVfs ? this.decodeCanvasFiles(encodedVfs) : {};
        const nextVfs = { ...existingVfs, ...(patch.vfsFiles ?? {}) };
        const primaryDraft = String(
            patch.draft ??
            nextVfs["draft.txt"] ??
            nextVfs["opinion_response.txt"] ??
            nextVfs["claims_amendment.txt"] ??
            nextVfs["canvas_artifacts.json"] ??
            ""
        ).trim();
        const intent = String(patch.intent || currentIntent || "document_drafting").trim();
        const metaLines = [
            ...(docIdLine ? [docIdLine] : []),
            `__INTENT__:${intent}`,
            `__VFS_FILES__:${this.encodeCanvasFiles(nextVfs)}`,
        ];

        return `${before ? `${before}\n\n` : ""}${marker}\n${metaLines.join("\n")}${primaryDraft ? `\n\n${primaryDraft}` : ""}`.trim();
    }

    // --- Cases ---

    async createCase(orgId: string, lawyerId: string, title: string): Promise<StoredCase> {
        const newCase: StoredCase = {
            id: this.createId("case"),
            orgId,
            lawyerId,
            title,
            status: "open",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await this.store.cases.insertOne(newCase);
        return newCase;
    }

    async listCases(orgId: string, lawyerId: string) {
        return this.store.cases.find({ orgId, lawyerId }).sort({ updatedAt: -1 }).toArray();
    }

    async updateCase(id: string, orgId: string, lawyerId: string, title: string): Promise<void> {
        await this.store.cases.updateOne(
            { id, orgId, lawyerId },
            { $set: { title, updatedAt: new Date().toISOString() } }
        );
    }

    async getCase(id: string, orgId: string, lawyerId: string) {
        const c = await this.store.cases.findOne({ id, orgId, lawyerId });
        if (!c) throw new NotFoundException("Case not found");
        return c;
    }

    // --- Sessions ---

    async createSession(caseId: string, lawyerId: string, title: string, threadId?: string): Promise<StoredSession> {
        const session: StoredSession = {
            id: this.createId("session"),
            caseId,
            lawyerId,
            threadId: threadId || this.createId("thread"), // Give it a unique AgentBus threadId
            title,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await this.store.sessions.insertOne(session);
        return session;
    }

    async listSessions(caseId: string, lawyerId: string) {
        return this.store.sessions.find({ caseId, lawyerId }).sort({ updatedAt: -1 }).toArray();
    }

    async listAllSessions(lawyerId: string) {
        return this.store.sessions.find({ lawyerId }).sort({ updatedAt: -1 }).toArray();
    }

    async getSession(id: string, lawyerId: string) {
        const s = await this.store.sessions.findOne({ id, lawyerId });
        if (!s) throw new NotFoundException("Session not found");
        return s;
    }

    async updateSessionTitle(id: string, lawyerId: string, title: string) {
        await this.store.sessions.updateOne(
            { id, lawyerId },
            { $set: { title, updatedAt: new Date().toISOString() } }
        );
    }

    async updateSessionThreadId(id: string, threadId: string) {
        await this.store.sessions.updateOne(
            { id },
            { $set: { threadId, updatedAt: new Date().toISOString() } }
        );
    }

    // --- Messages ---

    async saveMessage(sessionId: string, role: "user" | "assistant" | "system" | "tool", content: string, metadata?: { processingEvents?: any[], toolEvents?: any[] }) {
        const msg: StoredMessage = {
            id: this.createId("msg"),
            sessionId,
            role,
            content,
            createdAt: new Date().toISOString(),
            ...(metadata ? { metadata } : {})
        };
        await this.store.messages.insertOne(msg);

        // Update session and case updatedAt timestamps to sort the active thread at the top
        const now = msg.createdAt;
        await this.store.sessions.updateOne(
            { id: sessionId },
            { $set: { updatedAt: now } }
        );
        const session = await this.store.sessions.findOne({ id: sessionId });
        if (session && session.caseId) {
            await this.store.cases.updateOne(
                { id: session.caseId },
                { $set: { updatedAt: now } }
            );
        }
        return msg;
    }

    async getMessages(sessionId: string) {
        return this.store.messages.find({ sessionId }).sort({ createdAt: 1 }).toArray();
    }

    async updateCanvasMessage(
        sessionId: string,
        lawyerId: string,
        patch: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        await this.getSession(sessionId, lawyerId);
        const baseFilter: Record<string, any> = {
            sessionId,
            role: "assistant",
            content: { $regex: "__DRAFT_READY__" }
        };
        const message = patch.messageId
            ? await this.store.messages.findOne({ ...baseFilter, id: patch.messageId })
            : await this.store.messages.find(baseFilter).sort({ createdAt: -1 }).limit(1).next();
        if (!message) throw new NotFoundException("Canvas message not found");

        const nextContent = this.updateDraftReadyBlock(message.content, patch);
        if (!nextContent) throw new NotFoundException("Canvas marker not found");

        await this.store.messages.updateOne(
            { id: message.id, sessionId },
            { $set: { content: nextContent } }
        );
        await this.store.sessions.updateOne(
            { id: sessionId, lawyerId },
            { $set: { updatedAt: new Date().toISOString() } }
        );
        return { id: message.id };
    }

    async updateCanvasMessageInternal(
        sessionIdOrThreadId: string,
        patch: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        let session = await this.store.sessions.findOne({ id: sessionIdOrThreadId });
        if (!session) {
            session = await this.store.sessions.findOne({ threadId: sessionIdOrThreadId });
        }
        if (!session) throw new NotFoundException("Session not found");

        const sessionId = session.id;

        const baseFilter: Record<string, any> = {
            sessionId,
            role: "assistant",
            content: { $regex: "__DRAFT_READY__" }
        };
        const message = patch.messageId
            ? await this.store.messages.findOne({ ...baseFilter, id: patch.messageId })
            : await this.store.messages.find(baseFilter).sort({ createdAt: -1 }).limit(1).next();
        if (!message) throw new NotFoundException("Canvas message not found");

        const nextContent = this.updateDraftReadyBlock(message.content, patch);
        if (!nextContent) throw new NotFoundException("Canvas marker not found");

        await this.store.messages.updateOne(
            { id: message.id, sessionId },
            { $set: { content: nextContent } }
        );
        await this.store.sessions.updateOne(
            { id: sessionId },
            { $set: { updatedAt: new Date().toISOString() } }
        );
        return { id: message.id };
    }

    // --- User Preferences (Long Term Memory) ---

    async getUserPreferences(lawyerId: string) {
        return this.store.userPreferences.findOne({ lawyerId });
    }

    async updateUserPreferences(lawyerId: string, preferences: string) {
        const now = new Date().toISOString();
        await this.store.userPreferences.updateOne(
            { lawyerId },
            { $set: { preferences, lastUpdated: now }, $setOnInsert: { id: this.createId("pref") } },
            { upsert: true }
        );
    }

    // --- Distributed Concurrency Slots Locking ---

    async acquireSlot(userId: string, threadId: string): Promise<boolean> {
        const slotsCol = this.store.userSlots;
        
        // 1. Initialize slots if they don't exist
        const slotsCount = await slotsCol.countDocuments({ userId });
        if (slotsCount === 0) {
            try {
                await slotsCol.insertMany([
                    { userId, slotIndex: 0, activeThreadId: null, updatedAt: new Date().toISOString() },
                    { userId, slotIndex: 1, activeThreadId: null, updatedAt: new Date().toISOString() },
                    { userId, slotIndex: 2, activeThreadId: null, updatedAt: new Date().toISOString() },
                ]);
            } catch (err) {
                // Ignore duplicate key error in case of concurrent initialization
            }
        }
        
        // 2. Reclaim expired slots (> 4 hours)
        const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
        await slotsCol.updateMany(
            { userId, activeThreadId: { $ne: null }, updatedAt: { $lt: fourHoursAgo } },
            { $set: { activeThreadId: null, updatedAt: new Date().toISOString() } }
        );
        
        // 3. Atomically acquire one free slot
        const result = await slotsCol.updateOne(
            { userId, activeThreadId: null },
            { $set: { activeThreadId: threadId, updatedAt: new Date().toISOString() } }
        );
        
        return result.modifiedCount > 0;
    }

    async releaseSlot(userId: string, threadId: string) {
        await this.store.userSlots.updateOne(
            { userId, activeThreadId: threadId },
            { $set: { activeThreadId: null, updatedAt: new Date().toISOString() } }
        );
    }

    async updateSlotHeartbeat(userId: string, threadId: string) {
        await this.store.userSlots.updateOne(
            { userId, activeThreadId: threadId },
            { $set: { updatedAt: new Date().toISOString() } }
        );
    }
}
