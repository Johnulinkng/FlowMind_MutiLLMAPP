"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StoreService = void 0;
const common_1 = require("@nestjs/common");
const mongodb_1 = require("mongodb");
const env_1 = require("../../common/env");
let StoreService = class StoreService {
    mode = "mongodb";
    client;
    users;
    smsCodes;
    usageLogs;
    cases;
    sessions;
    messages;
    userPreferences;
    documents;
    oaOpinions;
    translations;
    terms;
    fileRegistry;
    async onModuleInit() {
        this.client = new mongodb_1.MongoClient(env_1.env.MONGODB_URI, {
            connectTimeoutMS: 15000,
            serverSelectionTimeoutMS: 15000,
            socketTimeoutMS: 15000
        });
        await this.client.connect();
        const db = this.client.db(env_1.env.MONGODB_DB_NAME);
        this.users = db.collection("users");
        this.smsCodes = db.collection("auth_sms_codes");
        this.usageLogs = db.collection("usage_logs");
        this.cases = db.collection("cases");
        this.sessions = db.collection("sessions");
        this.messages = db.collection("messages");
        this.userPreferences = db.collection("user_preferences");
        this.documents = db.collection("documents");
        this.oaOpinions = db.collection("oa_opinions");
        this.translations = db.collection("translations");
        this.terms = db.collection("terms");
        this.fileRegistry = db.collection("file_registry");
        await this.normalizeLegacyUserIdentifiers();
        await Promise.all([
            this.users.createIndex({ id: 1 }, { unique: true }),
            this.smsCodes.createIndex({ id: 1 }, { unique: true }),
            this.smsCodes.createIndex({ phone: 1, scene: 1, createdAt: -1 }),
            this.smsCodes.createIndex({ expiresAt: 1 }),
            this.usageLogs.createIndex({ id: 1 }, { unique: true }),
            this.usageLogs.createIndex({ userId: 1, createdAt: -1 }),
            this.usageLogs.createIndex({ createdAt: -1 }),
            this.cases.createIndex({ id: 1 }, { unique: true }),
            this.cases.createIndex({ orgId: 1, lawyerId: 1 }),
            this.sessions.createIndex({ id: 1 }, { unique: true }),
            this.sessions.createIndex({ caseId: 1 }),
            this.sessions.createIndex({ threadId: 1 }, { unique: true }),
            this.messages.createIndex({ id: 1 }, { unique: true }),
            this.messages.createIndex({ sessionId: 1, createdAt: 1 }),
            this.userPreferences.createIndex({ id: 1 }, { unique: true }),
            this.userPreferences.createIndex({ lawyerId: 1 }, { unique: true }),
            this.documents.createIndex({ id: 1 }, { unique: true }),
            this.documents.createIndex({ caseId: 1, uploadedAt: -1 }),
            this.oaOpinions.createIndex({ id: 1 }, { unique: true }),
            this.oaOpinions.createIndex({ documentId: 1 }),
            this.translations.createIndex({ id: 1 }, { unique: true }),
            this.translations.createIndex({ documentId: 1, version: -1 }),
            this.terms.createIndex({ id: 1 }, { unique: true }),
            this.terms.createIndex({ orgId: 1, userId: 1, zh: 1, en: 1 }),
            this.fileRegistry.createIndex({ raw_hash: 1 }, { unique: true }),
            this.fileRegistry.createIndex({ doc_id: 1 })
        ]);
        await Promise.all([
            this.ensureOptionalUniqueIndex({
                name: "email_1",
                key: { email: 1 },
                partialFilterExpression: { email: { $type: "string" } }
            }),
            this.ensureOptionalUniqueIndex({
                name: "phone_1",
                key: { phone: 1 },
                partialFilterExpression: { phone: { $type: "string" } }
            }),
            this.ensureOptionalUniqueIndex({
                name: "username_1",
                key: { username: 1 },
                partialFilterExpression: { username: { $type: "string" } }
            })
        ]);
    }
    async onModuleDestroy() {
        await this.client?.close();
    }
    async listUsers() {
        return this.users.find({}).sort({ createdAt: 1 }).toArray();
    }
    async findUserById(id) {
        return this.users.findOne({ id });
    }
    async findUserByPhone(phone) {
        return this.users.findOne({ phone });
    }
    async findUserByUsername(username) {
        return this.users.findOne({ username: username.toLowerCase() });
    }
    async findUserByIdentifier(identifier) {
        if (identifier.email) {
            return this.users.findOne({ email: identifier.email });
        }
        if (identifier.phone) {
            return this.users.findOne({ phone: identifier.phone });
        }
        return null;
    }
    async createUser(user) {
        const document = this.normalizeUserDocument(user);
        await this.users.insertOne(document);
        return document;
    }
    async updateUser(id, patch) {
        const update = this.buildUserPatch(patch);
        if (Object.keys(update).length > 0) {
            await this.users.updateOne({ id }, update);
        }
        return this.users.findOne({ id });
    }
    async createSmsCode(record) {
        await this.smsCodes.insertOne(record);
        return record;
    }
    async findLatestSmsCode(phone, scene) {
        return this.smsCodes.findOne({ phone, scene, usedAt: null }, { sort: { createdAt: -1 } });
    }
    async findRecentSmsCodeForRateLimit(phone, scene) {
        const sixtySecondsAgo = new Date(Date.now() - 60 * 1000).toISOString();
        return this.smsCodes.findOne({ phone, scene, createdAt: { $gte: sixtySecondsAgo } }, { sort: { createdAt: -1 } });
    }
    async markSmsCodeUsed(id, usedAt) {
        await this.smsCodes.updateOne({ id }, { $set: { usedAt } });
        return this.smsCodes.findOne({ id });
    }
    async incrementSmsCodeAttempts(id) {
        await this.smsCodes.updateOne({ id }, { $inc: { attempts: 1 } });
        return this.smsCodes.findOne({ id });
    }
    async appendUsage(log) {
        await this.usageLogs.insertOne(log);
        return log;
    }
    async listUsageLogs({ userId = null, from = null, limit = 0 } = {}) {
        const query = {};
        if (userId) {
            query.userId = userId;
        }
        if (from) {
            query.createdAt = { $gte: from };
        }
        let cursor = this.usageLogs.find(query).sort({ createdAt: -1 });
        if (limit > 0) {
            cursor = cursor.limit(limit);
        }
        return cursor.toArray();
    }
    async normalizeLegacyUserIdentifiers() {
        await Promise.all([
            this.users.updateMany({ $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] }, {
                $unset: { email: "" }
            }),
            this.users.updateMany({ $or: [{ phone: null }, { phone: "" }, { phone: { $exists: false } }] }, {
                $unset: { phone: "" }
            })
        ]);
    }
    async ensureOptionalUniqueIndex(input) {
        const existingIndexes = await this.users.indexes();
        const existing = existingIndexes.find((index) => index.name === input.name);
        const shouldRebuild = !existing ||
            existing.unique !== true ||
            existing.sparse === true ||
            JSON.stringify(existing.key ?? {}) !== JSON.stringify(input.key) ||
            JSON.stringify(existing.partialFilterExpression ?? null) !==
                JSON.stringify(input.partialFilterExpression);
        if (!shouldRebuild) {
            return;
        }
        if (existing) {
            await this.users.dropIndex(input.name);
        }
        await this.users.createIndex(input.key, {
            name: input.name,
            unique: true,
            partialFilterExpression: input.partialFilterExpression
        });
    }
    normalizeUserDocument(user) {
        const document = { ...user };
        if (!document.email) {
            delete document.email;
        }
        if (!document.phone) {
            delete document.phone;
        }
        return document;
    }
    buildUserPatch(patch) {
        const $set = {};
        const $unset = {};
        for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) {
                continue;
            }
            if ((key === "email" || key === "phone") && !value) {
                $unset[key] = "";
                continue;
            }
            $set[key] = value;
        }
        return {
            ...(Object.keys($set).length > 0 ? { $set } : {}),
            ...(Object.keys($unset).length > 0 ? { $unset } : {})
        };
    }
};
exports.StoreService = StoreService;
exports.StoreService = StoreService = __decorate([
    (0, common_1.Injectable)()
], StoreService);
