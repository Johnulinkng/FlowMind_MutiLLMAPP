import { Injectable, BadRequestException } from "@nestjs/common";
import { StoreService, type StoredTerm } from "../storage/store.service";
import * as crypto from "node:crypto";
import * as xlsx from "xlsx";

@Injectable()
export class TermsService {
    constructor(private readonly store: StoreService) { }

    async listTerms(orgId: string, limit = 100) {
        return this.store.terms.find({ orgId }).limit(limit).toArray();
    }

    async addTerm(orgId: string, data: { zh: string; en: string; domain?: string; source?: string }) {
        if (!data.zh || !data.en) throw new BadRequestException("Chinese and English terms are required");

        const term: StoredTerm = {
            id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
            orgId,
            zh: data.zh,
            en: data.en,
            domain: data.domain || "general",
            source: (data.source as any) || "manual"
        };
        
        await this.store.terms.insertOne(term);
        return term;
    }

    async importDictionary(orgId: string, base64Content: string) {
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
                
                termsToInsert.push({
                    id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
                    orgId,
                    zh: String(row[0]).trim(),
                    en: String(row[1]).trim(),
                    domain: row[2] != null ? String(row[2]).trim() : "general",
                    source: "import"
                });
            }

            if (termsToInsert.length > 0) {
                await this.store.terms.insertMany(termsToInsert);
            }

            return { imported: termsToInsert.length };
        } catch (err: any) {
            throw new BadRequestException(`Failed to parse file: ${err.message}`);
        }
    }

    async deleteTerm(orgId: string, termId: string) {
        const result = await this.store.terms.deleteOne({ id: termId, orgId });
        if (result.deletedCount === 0) {
            throw new BadRequestException(`Term not found or access denied`);
        }
        return { deleted: true, id: termId };
    }
}
