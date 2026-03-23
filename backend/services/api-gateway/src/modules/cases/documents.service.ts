import { Injectable, NotFoundException } from "@nestjs/common";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StoreService, type StoredDocument } from "../storage/store.service";

@Injectable()
export class DocumentsService {
    private readonly uploadDir = path.join(process.cwd(), "uploads");

    constructor(private readonly store: StoreService) { }

    async onModuleInit() {
        await fs.mkdir(this.uploadDir, { recursive: true });
    }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }

    async uploadDocumentBase64(
        caseId: string,
        lawyerId: string,
        filename: string,
        base64Content: string
    ): Promise<StoredDocument> {

        // Ensure case exists
        const c = await this.store.cases.findOne({ id: caseId, lawyerId });
        if (!c) throw new NotFoundException("Case not found");

        const id = this.createId("doc");
        const ext = path.extname(filename);
        const diskFilename = `${id}${ext}`;
        const storagePath = path.join(this.uploadDir, diskFilename);

        // Decode base64
        const buffer = Buffer.from(base64Content, 'base64');
        await fs.writeFile(storagePath, buffer);

        const doc: StoredDocument = {
            id,
            caseId,
            lawyerId,
            filename,
            mimeType: "application/octet-stream", // simplify MIME
            storagePath: storagePath,
            sizeBytes: buffer.length,
            uploadedAt: new Date().toISOString()
        };

        await this.store.documents.insertOne(doc);
        return doc;
    }

    async listDocuments(caseId: string, lawyerId: string) {
        return this.store.documents.find({ caseId, lawyerId }).sort({ uploadedAt: -1 }).toArray();
    }
}
