import { Injectable, BadRequestException } from "@nestjs/common";
import { StoreService, type StoredTerm } from "../storage/store.service";
import * as crypto from "node:crypto";
import * as xlsx from "xlsx";

@Injectable()
export class TermsService {
    constructor(private readonly store: StoreService) { }

    async listTerms(orgId: string, userId: string, limit = 1000) {
        const terms = await this.store.terms.find({ orgId, userId }).limit(limit).toArray();
        return terms.map((term) => this.normalizeStoredTerm(term));
    }

    private normalizeLanguageTerms(data: { zh?: string; en?: string; ja?: string; ko?: string; terms?: { zh?: string; en?: string; ja?: string; ko?: string } }) {
        const terms = {
            zh: String(data.terms?.zh ?? data.zh ?? "").trim(),
            en: String(data.terms?.en ?? data.en ?? "").trim(),
            ja: String(data.terms?.ja ?? data.ja ?? "").trim(),
            ko: String(data.terms?.ko ?? data.ko ?? "").trim(),
        };
        return Object.fromEntries(Object.entries(terms).filter(([, value]) => value)) as { zh?: string; en?: string; ja?: string; ko?: string };
    }

    private normalizeStoredTerm(term: StoredTerm): StoredTerm {
        const terms = this.normalizeLanguageTerms(term);
        return {
            ...term,
            terms,
            zh: terms.zh ?? term.zh ?? "",
            en: terms.en ?? term.en ?? "",
            ...(terms.ja ? { ja: terms.ja } : {}),
            ...(terms.ko ? { ko: terms.ko } : {}),
        };
    }

    private termIdentity(orgId: string, userId: string, terms: { zh?: string; en?: string; ja?: string; ko?: string }) {
        const query: any = { orgId, userId };
        if (terms.zh) query["terms.zh"] = terms.zh;
        if (terms.en) query["terms.en"] = terms.en;
        if (terms.ja) query["terms.ja"] = terms.ja;
        if (terms.ko) query["terms.ko"] = terms.ko;
        return query;
    }

    async addTerm(orgId: string, userId: string, data: {
        zh?: string;
        en?: string;
        ja?: string;
        ko?: string;
        terms?: { zh?: string; en?: string; ja?: string; ko?: string };
        domain?: string;
        source?: string;
        sourceLanguage?: "zh" | "en" | "ja" | "ko";
        targetLanguage?: "zh" | "en" | "ja" | "ko";
        projectId?: string;
        patentFamilyId?: string;
        confidence?: number;
        confirmationLevel?: "unreviewed" | "suggested" | "confirmed" | "rejected";
    }) {
        const terms = this.normalizeLanguageTerms(data);
        const filledCount = Object.values(terms).filter(Boolean).length;
        if (filledCount < 2) throw new BadRequestException("At least two language terms are required");
        if (Object.values(terms).some(value => String(value || "").length > 500 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(String(value || "")))) {
            throw new BadRequestException("Term values contain invalid control characters or exceed 500 characters");
        }

        const languages = Object.keys(terms) as Array<"zh" | "en" | "ja" | "ko">;
        const sourceLanguage = data.sourceLanguage && terms[data.sourceLanguage] ? data.sourceLanguage : languages[0];
        const targetLanguage = data.targetLanguage && terms[data.targetLanguage] && data.targetLanguage !== sourceLanguage
            ? data.targetLanguage
            : languages.find(language => language !== sourceLanguage);
        if (!sourceLanguage || !targetLanguage) throw new BadRequestException("A source and target language are required");

        const identity = this.termIdentity(orgId, userId, terms);
        const legacyOr: any[] = [];
        if (terms.zh && terms.en) legacyOr.push({ orgId, userId, zh: terms.zh, en: terms.en });
        if (Object.keys(identity).length > 2) legacyOr.push(identity);
        const existing = legacyOr.length > 0
            ? await this.store.terms.find({ $or: legacyOr }).limit(1).toArray()
            : [];
        if (existing[0]) return this.normalizeStoredTerm(existing[0]);

        const sourceValue = terms[sourceLanguage]!;
        const targetValue = terms[targetLanguage]!;
        const conflictCandidates = await this.store.terms.find({
            orgId,
            userId,
            $or: [
                { [`terms.${sourceLanguage}`]: sourceValue },
                { [sourceLanguage]: sourceValue },
            ],
            status: { $ne: "quarantined" },
        } as any).limit(50).toArray();
        const conflicts = conflictCandidates.filter(candidate => {
            const normalized = this.normalizeLanguageTerms(candidate);
            return normalized[targetLanguage] && normalized[targetLanguage] !== targetValue;
        });
        const conflictGroupId = conflicts[0]?.conflictGroupId || (conflicts.length > 0
            ? `term_conflict_${crypto.createHash("sha256").update(`${orgId}\n${userId}\n${sourceLanguage}\n${sourceValue}`).digest("hex").slice(0, 24)}`
            : undefined);
        const defaultConfirmation = data.source === "import" ? "suggested" : "confirmed";
        const confirmationLevel = data.confirmationLevel || defaultConfirmation;

        const term: StoredTerm = {
            id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
            orgId,
            userId,
            zh: terms.zh ?? "",
            en: terms.en ?? "",
            ...(terms.ja ? { ja: terms.ja } : {}),
            ...(terms.ko ? { ko: terms.ko } : {}),
            terms,
            domain: data.domain || "general",
            source: (data.source as any) || "manual",
            sourceLanguage,
            targetLanguage,
            ...(data.projectId ? { projectId: data.projectId.trim() } : {}),
            ...(data.patentFamilyId ? { patentFamilyId: data.patentFamilyId.trim() } : {}),
            confidence: Math.min(1, Math.max(0, Number.isFinite(data.confidence) ? Number(data.confidence) : confirmationLevel === "confirmed" ? 1 : 0.6)),
            confirmationLevel,
            version: 1,
            status: confirmationLevel === "rejected" ? "quarantined" : "active",
            isPreferred: confirmationLevel === "confirmed",
            ...(conflictGroupId ? { conflictGroupId } : {}),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };

        if (conflictGroupId) {
            const conflictUpdate: Record<string, unknown> = {
                conflictGroupId,
                updatedAt: new Date().toISOString(),
            };
            if (confirmationLevel === "confirmed") conflictUpdate.isPreferred = false;
            await this.store.terms.updateMany(
                { id: { $in: conflicts.map(conflict => conflict.id) } },
                {
                    $set: conflictUpdate,
                } as any,
            );
        }
        await this.store.terms.insertOne(term);
        return term;
    }

    async updateTerm(orgId: string, userId: string, termId: string, data: {
        zh?: string;
        en?: string;
        ja?: string;
        ko?: string;
        terms?: { zh?: string; en?: string; ja?: string; ko?: string };
        domain?: string;
        sourceLanguage?: "zh" | "en" | "ja" | "ko";
        targetLanguage?: "zh" | "en" | "ja" | "ko";
        projectId?: string;
        patentFamilyId?: string;
        confidence?: number;
        confirmationLevel?: "unreviewed" | "suggested" | "confirmed" | "rejected";
        isPreferred?: boolean;
    }) {
        const existing = await this.store.terms.findOne({ id: termId, orgId, userId });
        if (!existing) throw new BadRequestException("Term not found or access denied");
        const terms = this.normalizeLanguageTerms({ ...existing, ...data, terms: data.terms ?? existing.terms });
        if (Object.values(terms).filter(Boolean).length < 2) throw new BadRequestException("At least two language terms are required");
        if (Object.values(terms).some(value => String(value || "").length > 500 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(String(value || "")))) {
            throw new BadRequestException("Term values contain invalid control characters or exceed 500 characters");
        }
        const now = new Date().toISOString();
        const nextVersion = (existing.version || 1) + 1;
        const confirmationLevel = data.confirmationLevel || existing.confirmationLevel || "confirmed";
        const sourceLanguage = data.sourceLanguage || existing.sourceLanguage || (Object.keys(terms)[0] as "zh" | "en" | "ja" | "ko");
        const targetLanguage = data.targetLanguage || existing.targetLanguage || (Object.keys(terms).find(language => language !== sourceLanguage) as "zh" | "en" | "ja" | "ko" | undefined);
        if (!sourceLanguage || !targetLanguage || !terms[sourceLanguage] || !terms[targetLanguage]) {
            throw new BadRequestException("A source and target language are required");
        }
        const conflictCandidates = await this.store.terms.find({
            orgId,
            userId,
            id: { $ne: termId },
            $or: [
                { [`terms.${sourceLanguage}`]: terms[sourceLanguage] },
                { [sourceLanguage]: terms[sourceLanguage] },
            ],
            status: { $ne: "quarantined" },
        } as any).limit(50).toArray();
        const conflicts = conflictCandidates.filter(candidate => {
            const candidateTerms = this.normalizeLanguageTerms(candidate);
            return candidateTerms[targetLanguage] && candidateTerms[targetLanguage] !== terms[targetLanguage];
        });
        const conflictGroupId = existing.conflictGroupId || conflicts[0]?.conflictGroupId || (conflicts.length > 0
            ? `term_conflict_${crypto.createHash("sha256").update(`${orgId}\n${userId}\n${sourceLanguage}\n${terms[sourceLanguage]}`).digest("hex").slice(0, 24)}`
            : undefined);
        const revisionHistory = [
            ...(existing.revisionHistory || []),
            { version: existing.version || 1, terms: this.normalizeLanguageTerms(existing), changedAt: now, changedBy: userId },
        ].slice(-20);
        await this.store.terms.updateOne(
            { id: termId, orgId, userId },
            {
                $set: {
                    terms,
                    zh: terms.zh || "",
                    en: terms.en || "",
                    ja: terms.ja,
                    ko: terms.ko,
                    domain: data.domain?.trim() || existing.domain,
                    sourceLanguage,
                    targetLanguage,
                    projectId: data.projectId?.trim() || existing.projectId,
                    patentFamilyId: data.patentFamilyId?.trim() || existing.patentFamilyId,
                    confidence: Number.isFinite(data.confidence) ? Math.min(1, Math.max(0, Number(data.confidence))) : existing.confidence,
                    confirmationLevel,
                    status: confirmationLevel === "rejected" ? "quarantined" : "active",
                    isPreferred: data.isPreferred ?? existing.isPreferred ?? true,
                    ...(conflictGroupId ? { conflictGroupId } : {}),
                    version: nextVersion,
                    revisionHistory,
                    updatedAt: now,
                },
            },
        );
        if (conflictGroupId && conflicts.length > 0) {
            await this.store.terms.updateMany(
                { id: { $in: conflicts.map(conflict => conflict.id) } },
                { $set: {
                    conflictGroupId,
                    ...((data.isPreferred ?? existing.isPreferred) ? { isPreferred: false } : {}),
                    updatedAt: now,
                } },
            );
        }
        if ((data.isPreferred ?? existing.isPreferred) && conflictGroupId) {
            await this.store.terms.updateMany(
                { orgId, userId, conflictGroupId, id: { $ne: termId } },
                { $set: { isPreferred: false, updatedAt: now } },
            );
        }
        return this.normalizeStoredTerm((await this.store.terms.findOne({ id: termId }))!);
    }

    async importDictionary(orgId: string, userId: string, base64Content: string) {
        try {
            const buffer = Buffer.from(base64Content, 'base64');
            const workbook = this.readDictionaryWorkbook(buffer);
            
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
            const header = (rows[0] ?? []).map((item: unknown) => String(item || "").trim().toLowerCase());
            const findColumn = (aliases: string[], fallback: number) => {
                const idx = header.findIndex((cell: string) => aliases.includes(cell));
                return idx >= 0 ? idx : fallback;
            };
            const zhCol = findColumn(["zh", "中文", "中文术语", "chinese"], 0);
            const enCol = findColumn(["en", "english", "英文", "英文术语"], 1);
            const jaCol = findColumn(["ja", "jp", "japanese", "日本語", "日文", "日语"], 2);
            const koCol = findColumn(["ko", "kr", "korean", "한국어", "韩文", "韩语"], 3);
            const domainCol = findColumn(["domain", "领域", "适用领域"], 4);
            for (let i = 1; i < rows.length; i++) {
                const row = rows[i];
                if (!Array.isArray(row)) continue;
                const terms = this.normalizeLanguageTerms({
                    zh: row[zhCol] != null ? String(row[zhCol]).trim() : "",
                    en: row[enCol] != null ? String(row[enCol]).trim() : "",
                    ja: row[jaCol] != null ? String(row[jaCol]).trim() : "",
                    ko: row[koCol] != null ? String(row[koCol]).trim() : "",
                });
                if (Object.values(terms).filter(Boolean).length < 2) continue;
                
                termsToInsert.push({
                    id: `term_${crypto.randomUUID().replace(/-/g, "")}`,
                    orgId,
                    userId,
                    zh: terms.zh ?? "",
                    en: terms.en ?? "",
                    ...(terms.ja ? { ja: terms.ja } : {}),
                    ...(terms.ko ? { ko: terms.ko } : {}),
                    terms,
                    domain: row[domainCol] != null ? String(row[domainCol]).trim() : "general",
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

    private readDictionaryWorkbook(buffer: Buffer) {
        const isZipWorkbook = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
        if (isZipWorkbook) return xlsx.read(buffer, { type: "buffer" });

        const csvText = buffer.toString("utf8").replace(/^\uFEFF/, "");
        return xlsx.read(csvText, { type: "string" });
    }

    async deleteTerm(orgId: string, userId: string, termId: string) {
        const result = await this.store.terms.deleteOne({ id: termId, orgId, userId });
        if (result.deletedCount === 0) {
            throw new BadRequestException(`Term not found or access denied`);
        }
        return { deleted: true, id: termId };
    }
}
