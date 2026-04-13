import { Injectable, InternalServerErrorException } from "@nestjs/common";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { StoreService } from "../storage/store.service";

import { Document, Packer, Paragraph, TextRun } from "docx";

@Injectable()
export class ExportService {
    async onModuleInit() {}

    async exportDocx(caseId: string, draftContent: string): Promise<Buffer> {
        try {
            // 解析Markdown，逐行生成Word段落
            const lines = draftContent
                .replace(/```markdown/g, "")
                .replace(/```/g, "")
                .split("\n");

            const paragraphs = lines.map(line => {
                const isHeading = line.startsWith("#");
                const cleanLine = line.replace(/^#+\s*/, "").trim();
                
                return new Paragraph({
                    children: [new TextRun({ text: cleanLine, size: isHeading ? 32 : 24, bold: isHeading })],
                    spacing: { after: 200 }
                });
            });

            const doc = new Document({
                sections: [{ properties: {}, children: paragraphs }],
            });

            const buf = await Packer.toBuffer(doc);
            return Buffer.from(buf);
        } catch (error) {
            console.error("[ExportService] Failed to generate Word document:", error);
            throw new InternalServerErrorException("Failed to generate DOCX");
        }
    }
}
