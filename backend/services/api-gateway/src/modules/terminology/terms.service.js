"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TermsService = void 0;
const common_1 = require("@nestjs/common");
const store_service_1 = require("../storage/store.service");
const crypto = require("node:crypto");
const xlsx = require("xlsx");
let TermsService = class TermsService {
    store;
    constructor(store) {
        this.store = store;
    }
    async listTerms(orgId, userId, limit = 1000) {
        return this.store.terms.find({ orgId, userId }).limit(limit).toArray();
    }
    async addTerm(orgId, userId, data) {
        const zh = String(data.zh || "").trim();
        const en = String(data.en || "").trim();
        if (!zh || !en)
            throw new common_1.BadRequestException("Chinese and English terms are required");
        const existing = await this.store.terms.find({ orgId, userId, zh, en }).limit(1).toArray();
        if (existing[0])
            return existing[0];
        const term = {
            id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
            orgId,
            userId,
            zh,
            en,
            domain: data.domain || "general",
            source: data.source || "manual",
            createdAt: new Date().toISOString(),
        };
        await this.store.terms.insertOne(term);
        return term;
    }
    async importDictionary(orgId, userId, base64Content) {
        try {
            const buffer = Buffer.from(base64Content, 'base64');
            const workbook = xlsx.read(buffer, { type: 'buffer' });
            if (workbook.SheetNames.length === 0) {
                throw new common_1.BadRequestException("File is empty or unrecognized format");
            }
            const sheetName = workbook.SheetNames[0];
            const worksheet = workbook.Sheets[sheetName];
            if (!worksheet) {
                throw new common_1.BadRequestException("Worksheet is missing");
            }
            const rows = xlsx.utils.sheet_to_json(worksheet, { header: 1 });
            const termsToInsert = [];
            for (let i = 1; i < rows.length; i++) {
                const row = rows[i];
                if (row[0] == null || row[1] == null)
                    continue; // Skip invalid rows
                const zh = String(row[0]).trim();
                const en = String(row[1]).trim();
                if (!zh || !en)
                    continue;
                termsToInsert.push({
                    id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
                    orgId,
                    userId,
                    zh,
                    en,
                    domain: row[2] != null ? String(row[2]).trim() : "general",
                    source: "import",
                    createdAt: new Date().toISOString(),
                });
            }
            if (termsToInsert.length > 0) {
                for (const term of termsToInsert) {
                    await this.addTerm(orgId, userId, term);
                }
            }
            return { imported: termsToInsert.length };
        }
        catch (err) {
            throw new common_1.BadRequestException(`Failed to parse file: ${err.message}`);
        }
    }
    async deleteTerm(orgId, userId, termId) {
        const result = await this.store.terms.deleteOne({ id: termId, orgId, userId });
        if (result.deletedCount === 0) {
            throw new common_1.BadRequestException(`Term not found or access denied`);
        }
        return { deleted: true, id: termId };
    }
};
exports.TermsService = TermsService;
exports.TermsService = TermsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [store_service_1.StoreService])
], TermsService);
