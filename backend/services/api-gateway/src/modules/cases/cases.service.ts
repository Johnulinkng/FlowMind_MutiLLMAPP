import { Injectable, NotFoundException, ForbiddenException } from "@nestjs/common";
import * as crypto from "node:crypto";
import {
    StoreService,
    type StoredCase,
    type StoredSession,
    type StoredMessage,
    type StoredMessageAttachment,
    type StoredUserPreference
} from "../storage/store.service";

@Injectable()
export class CasesService {
    constructor(private readonly store: StoreService) { }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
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

    async createSession(caseId: string, lawyerId: string, title: string): Promise<StoredSession> {
        const session: StoredSession = {
            id: this.createId("session"),
            caseId,
            lawyerId,
            threadId: this.createId("thread"), // Give it a unique AgentBus threadId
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

    // --- Messages ---

    async saveMessage(
        sessionId: string,
        role: "user" | "assistant" | "system" | "tool",
        content: string,
        attachments?: StoredMessageAttachment[]
    ) {
        const msg: StoredMessage = {
            id: this.createId("msg"),
            sessionId,
            role,
            content,
            createdAt: new Date().toISOString(),
            ...(attachments && attachments.length > 0 ? { attachments } : {})
        };
        await this.store.messages.insertOne(msg);
        return msg;
    }

    async getMessages(sessionId: string) {
        return this.store.messages.find({ sessionId }).sort({ createdAt: 1 }).toArray();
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
}
