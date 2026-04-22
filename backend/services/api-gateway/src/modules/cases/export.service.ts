import { Injectable, InternalServerErrorException } from "@nestjs/common";
import { Document, Packer, Paragraph, TextRun } from "docx";

@Injectable()
export class ExportService {
    async onModuleInit() {}

    async exportDocx(caseId: string, draftContent: string): Promise<Buffer> {
        try {
            const lines = draftContent
                .replace(/```markdown/g, "")
                .replace(/```/g, "")
                .split("\n");

            const paragraphs = lines.map(line => {
                const isH1 = line.startsWith("# ");
                const isH2 = line.startsWith("## ");
                const isH3 = line.startsWith("### ");
                const cleanLine = line.replace(/^#+\s*/, "").trim();

                return new Paragraph({
                    children: [new TextRun({
                        text: cleanLine,
                        size: isH1 ? 36 : isH2 ? 30 : isH3 ? 26 : 24,
                        bold: isH1 || isH2 || isH3
                    })],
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

    async exportPdf(caseId: string, draftContent: string): Promise<Buffer> {
        try {
            // Generate a minimal valid PDF from markdown text without external deps
            const cleaned = draftContent
                .replace(/```[a-z]*/g, "")
                .replace(/```/g, "")
                .replace(/\*\*(.+?)\*\*/g, "$1")
                .replace(/\*(.+?)\*/g, "$1")
                .replace(/#{1,6}\s+/g, "")
                .trim();

            const lines = cleaned.split("\n").filter((l: string) => l.trim().length > 0);

            const maxCharsPerLine = 90;
            const lineH = 16;
            const margin = 50;
            const startY = 800;
            const pageWidth = 595;

            // Build content lines
            const contentLines: string[] = [];
            for (const rawLine of lines) {
                for (let i = 0; i < rawLine.length; i += maxCharsPerLine) {
                    const segment = rawLine.slice(i, i + maxCharsPerLine)
                        .replace(/\\/g, "\\\\")
                        .replace(/\(/g, "\\(")
                        .replace(/\)/g, "\\)");
                    contentLines.push(segment);
                }
                contentLines.push("");
            }

            let streamStr = `BT\n/F1 11 Tf\n${lineH} TL\n${margin} ${startY} Td\n`;
            for (const cl of contentLines) {
                streamStr += cl === "" ? "T*\n" : `(${cl}) Tj T*\n`;
            }
            streamStr += "ET\n";

            // Assemble PDF
            const parts: Buffer[] = [];
            const objOffsets: number[] = [];
            let pos = 0;

            const push = (s: string) => {
                const buf = Buffer.from(s, "binary");
                parts.push(buf);
                pos += buf.length;
            };

            push("%PDF-1.4\n");
            objOffsets[1] = pos;
            push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
            objOffsets[2] = pos;
            push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
            objOffsets[5] = pos;
            push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

            const streamBuf = Buffer.from(streamStr, "binary");
            objOffsets[4] = pos;
            push(`4 0 obj\n<< /Length ${streamBuf.length} >>\nstream\n`);
            parts.push(streamBuf);
            pos += streamBuf.length;
            push("\nendstream\nendobj\n");

            objOffsets[3] = pos;
            push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n`);

            const xrefPos = pos;
            push("xref\n0 6\n");
            push("0000000000 65535 f \n");
            for (let i = 1; i <= 5; i++) {
                push(String(objOffsets[i] ?? 0).padStart(10, "0") + " 00000 n \n");
            }
            push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

            return Buffer.concat(parts);
        } catch (error) {
            console.error("[ExportService] Failed to generate PDF:", error);
            throw new InternalServerErrorException("Failed to generate PDF");
        }
    }
}
