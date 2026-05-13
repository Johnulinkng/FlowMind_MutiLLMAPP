import { Injectable, BadRequestException } from "@nestjs/common";
import { StoreService, type StoredTerm } from "../storage/store.service";
import * as crypto from "node:crypto";
import * as xlsx from "xlsx";

@Injectable()
export class TermsService {
    constructor(private readonly store: StoreService) { }

    async listTerms(orgId: string, userId: string, limit = 1000) {
        return this.store.terms.find({ orgId, userId }).limit(limit).toArray();
    }

    async addTerm(orgId: string, userId: string, data: { zh: string; en: string; domain?: string; source?: string }) {
        const zh = String(data.zh || "").trim();
        const en = String(data.en || "").trim();
        if (!zh || !en) throw new BadRequestException("Chinese and English terms are required");

        const existing = await this.store.terms.find({ orgId, userId, zh, en }).limit(1).toArray();
        if (existing[0]) return existing[0];

        const term: StoredTerm = {
            id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
            orgId,
            userId,
            zh,
            en,
            domain: data.domain || "general",
            source: (data.source as any) || "manual",
            createdAt: new Date().toISOString(),
        };
        
        await this.store.terms.insertOne(term);
        return term;
    }

    async importDictionary(orgId: string, userId: string, base64Content: string) {
        try {
            const buffer = Buffer.from(base64Content, 'base64');
            const workbook = xlsx.read(buffer, { type: 'buffer' });
            
            if (workbook.SheetNames.length === 0) {
                throw new BadRequestException("File is empty or unrecognized format");
            }

            const sheetName = workbook.SheetNames[0] as string;
            const worksheet = workbook.Sheets[sheetName];
            if (!worksheet) {
                throw new BadRequestException("Worksheet is missing");
            }
            const rows: any[] = xlsx.utils.sheet_to_json(worksheet, { header: 1 });
            
            const termsToInsert: StoredTerm[] = [];
            for (let i = 1; i < rows.length; i++) {
                const row = rows[i];
                if (row[0] == null || row[1] == null) continue; // Skip invalid rows
                const zh = String(row[0]).trim();
                const en = String(row[1]).trim();
                if (!zh || !en) continue;
                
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
        } catch (err: any) {
            throw new BadRequestException(`Failed to parse file: ${err.message}`);
        }
    }

    async deleteTerm(orgId: string, userId: string, termId: string) {
        const result = await this.store.terms.deleteOne({ id: termId, orgId, userId });
        if (result.deletedCount === 0) {
            throw new BadRequestException(`Term not found or access denied`);
        }
        return { deleted: true, id: termId };
    }
}
