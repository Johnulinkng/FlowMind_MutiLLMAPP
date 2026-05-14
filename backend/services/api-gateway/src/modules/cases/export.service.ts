import { Injectable, InternalServerErrorException } from "@nestjs/common";
import { Document, Packer, Paragraph, TextRun } from "docx";
import PDFDocument = require("pdfkit");
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

type ExportLine = {
    text: string;
    level: 0 | 1 | 2 | 3;
    bullet: boolean;
};

const execFileAsync = promisify(execFile);
const PDFKIT_FONT_CANDIDATES = [
    process.env.FLOWMIND_PDF_FONT_PATH,
    "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "C:/Windows/Fonts/Deng.ttf",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsunb.ttf",
].filter(Boolean) as string[];
const LIBREOFFICE_BINARIES = ["libreoffice", "soffice"];

@Injectable()
export class ExportService {
    async onModuleInit() {}

    async exportDocx(caseId: string, draftContent: string): Promise<Buffer> {
        try {
            const lines = this.toExportLines(draftContent);

            const paragraphs = lines.length > 0
                ? lines.map(line => {
                    const prefix = line.bullet ? "• " : "";

                    return new Paragraph({
                        children: [new TextRun({
                            text: `${prefix}${line.text}`,
                            size: line.level === 1 ? 36 : line.level === 2 ? 30 : line.level === 3 ? 26 : 24,
                            bold: line.level > 0
                        })],
                        spacing: { after: line.level > 0 ? 240 : 180 }
                    });
                })
                : [
                    new Paragraph({
                        children: [new TextRun({ text: "无可导出的内容", size: 24 })],
                    }),
                ];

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
            const officePdf = await this.tryExportPdfViaLibreOffice(caseId, draftContent);
            if (officePdf) return officePdf;

            console.warn("[ExportService] LibreOffice PDF conversion unavailable; falling back to pdfkit.");
            return await this.exportPdfWithPdfKit(caseId, draftContent);
        } catch (error) {
            console.error("[ExportService] Failed to generate PDF:", error);
            throw new InternalServerErrorException("Failed to generate PDF");
        }
    }

    private async tryExportPdfViaLibreOffice(caseId: string, draftContent: string): Promise<Buffer | null> {
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "flowmind-export-"));
        const inputPath = path.join(tempDir, "flowmind-export.docx");
        const outputPath = path.join(tempDir, "flowmind-export.pdf");
        const profileDir = path.join(tempDir, "lo-profile");
        let lastError: unknown = null;

        try {
            await fs.promises.mkdir(profileDir, { recursive: true });
            await fs.promises.writeFile(inputPath, await this.exportDocx(caseId, draftContent));

            for (const binary of LIBREOFFICE_BINARIES) {
                try {
                    await execFileAsync(binary, [
                        "--headless",
                        "--nologo",
                        "--nofirststartwizard",
                        "--nodefault",
                        "--nolockcheck",
                        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
                        "--convert-to",
                        "pdf:writer_pdf_Export",
                        "--outdir",
                        tempDir,
                        inputPath,
                    ], {
                        timeout: 120_000,
                        windowsHide: true,
                    });

                    const pdf = await fs.promises.readFile(outputPath);
                    if (pdf.length > 0) return pdf;
                } catch (err) {
                    lastError = err;
                }
            }

            if (lastError) {
                console.warn("[ExportService] LibreOffice PDF conversion failed:", lastError);
            }
            return null;
        } finally {
            await fs.promises.rm(tempDir, { recursive: true, force: true });
        }
    }

    private async exportPdfWithPdfKit(caseId: string, draftContent: string): Promise<Buffer> {
            const lines = this.toExportLines(draftContent);

            return await new Promise<Buffer>((resolve, reject) => {
                const doc = new PDFDocument({
                    size: "A4",
                    margin: 54,
                    autoFirstPage: true,
                    info: {
                        Title: `FlowMind Export ${caseId}`,
                        Producer: "FlowMind",
                    },
                });
                const chunks: Buffer[] = [];
                doc.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
                doc.on("error", reject);
                doc.on("end", () => resolve(Buffer.concat(chunks)));

                const fontPath = this.resolvePdfFontPath();
                if (fontPath) {
                    doc.registerFont("FlowMindBody", fontPath);
                    doc.font("FlowMindBody");
                } else {
                    console.warn("[ExportService] No CJK PDF font found; falling back to Helvetica.");
                    doc.font("Helvetica");
                }

                doc.fillColor("#1f2937");

                if (lines.length === 0) {
                    doc.fontSize(12).text("无可导出的内容", { lineGap: 4 });
                }

                for (const line of lines) {
                    if (!line.text.trim()) {
                        doc.moveDown(0.45);
                        continue;
                    }

                    const fontSize = line.level === 1 ? 18 : line.level === 2 ? 15 : line.level === 3 ? 13 : 11;
                    const paragraphGap = line.level > 0 ? 8 : 5;
                    const text = line.bullet ? `• ${line.text}` : line.text;

                    doc
                        .fontSize(fontSize)
                        .text(text, {
                            width: doc.page.width - doc.page.margins.left - doc.page.margins.right,
                            lineGap: line.level > 0 ? 6 : 4,
                            paragraphGap,
                        });
                }

                doc.end();
            });
    }

    private resolvePdfFontPath(): string | null {
        return PDFKIT_FONT_CANDIDATES.find(candidate => {
            try {
                return fs.existsSync(candidate);
            } catch {
                return false;
            }
        }) ?? null;
    }

    private toExportLines(content: string): ExportLine[] {
        const cleaned = this.cleanExportContent(content);
        return cleaned
            .split("\n")
            .map(raw => this.parseExportLine(raw))
            .filter(line => line.text.trim().length > 0);
    }

    private parseExportLine(rawLine: string): ExportLine {
        const trimmed = rawLine.trim();
        const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
            return {
                text: this.cleanInlineMarkdown(heading[2] ?? ""),
                level: heading[1]?.length as 1 | 2 | 3,
                bullet: false,
            };
        }

        const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
        if (bullet) {
            return {
                text: this.cleanInlineMarkdown(bullet[1] ?? ""),
                level: 0,
                bullet: true,
            };
        }

        return {
            text: this.cleanInlineMarkdown(trimmed),
            level: 0,
            bullet: false,
        };
    }

    private cleanExportContent(content: string): string {
        return (content ?? "")
            .replace(/\r\n/g, "\n")
            .replace(/^```[a-zA-Z0-9_-]*\s*\n/gm, "")
            .replace(/^```\s*$/gm, "")
            .replace(/^__DRAFT_READY__.*$/gm, "")
            .replace(/^__DOC_ID__:.*$/gm, "")
            .replace(/^__INTENT__:.*$/gm, "")
            .replace(/^__VFS_FILES__:.*$/gm, "")
            .replace(/<mark\s+risk="(?:safe|warn|danger)">([\s\S]*?)<\/mark>/g, "$1")
            .trim();
    }

    private cleanInlineMarkdown(text: string): string {
        return text
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
            .replace(/[`*_~]/g, "")
            .replace(/<[^>]+>/g, "")
            .trim();
    }
}
