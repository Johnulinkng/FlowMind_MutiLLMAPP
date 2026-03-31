import { Injectable, InternalServerErrorException } from "@nestjs/common";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { StoreService } from "../storage/store.service";

@Injectable()
export class ExportService {
    private readonly templatesDir = path.join(process.cwd(), "templates");

    constructor(private readonly store: StoreService) { }

    async onModuleInit() {
        await fs.mkdir(this.templatesDir, { recursive: true });
        
        // Ensure a default template exists
        const defaultTemplatePath = path.join(this.templatesDir, "default.docx");
        const exists = await fs.access(defaultTemplatePath).then(() => true).catch(() => false);
        if (!exists) {
            // For production, we should supply a real DOCX. For now, if missing, we'll try to generate a blank one or fail gracefully.
            console.warn("[ExportService] Missing default.docx template in /templates");
        }
    }

    async exportDocx(caseId: string, draftContent: string): Promise<Buffer> {
        try {
            const templatePath = path.join(this.templatesDir, "default.docx");
            let content: Buffer;
            
            try {
                content = await fs.readFile(templatePath);
            } catch (e) {
                // Return a raw text Buffer if template is missing but we want to avoid crashing (fallback)
                return Buffer.from(draftContent, "utf-8");
            }

            const zip = new PizZip(content);
            const doc = new Docxtemplater(zip, {
                paragraphLoop: true,
                linebreaks: true,
            });

            // Clean up markdown block syntax for Word
            const cleanDraft = draftContent.replace(/```markdown\n/g, "").replace(/```/g, "");

            // Inject context
            doc.render({
                draft_content: cleanDraft,
                generation_date: new Date().toLocaleDateString("zh-CN")
            });

            const buf = doc.getZip().generate({
                type: "nodebuffer",
                compression: "DEFLATE",
            });

            return buf;
        } catch (error) {
            console.error("[ExportService] Failed to generate Word document:", error);
            throw new InternalServerErrorException("Failed to generate DOCX");
        }
    }
}
