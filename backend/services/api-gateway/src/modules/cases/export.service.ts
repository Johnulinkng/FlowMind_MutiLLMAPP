import { Injectable, InternalServerErrorException } from "@nestjs/common";
import { Document, Packer, Paragraph, TextRun, ImageRun } from "docx";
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

export type ExportBlock = 
    | { type: "text"; lines: ExportLine[] }
    | { type: "image"; buffer: Buffer; width: number; height: number };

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
            const blocks = await this.parseDraftContentToBlocks(draftContent);
            const paragraphs: Paragraph[] = [];

            if (blocks.length === 0) {
                paragraphs.push(new Paragraph({
                    children: [new TextRun({ text: "无可导出的内容", size: 24 })],
                }));
            } else {
                for (const block of blocks) {
                    if (block.type === "image") {
                        const maxWidth = 550;
                        const scale = block.width > maxWidth ? maxWidth / block.width : 1;
                        paragraphs.push(new Paragraph({
                            children: [new ImageRun({
                                data: block.buffer,
                                type: "png",
                                transformation: {
                                    width: Math.floor(block.width * scale),
                                    height: Math.floor(block.height * scale),
                                }
                            })],
                            spacing: { after: 240 }
                        }));
                    } else {
                        for (const line of block.lines) {
                            const prefix = line.bullet ? "• " : "";
                            paragraphs.push(new Paragraph({
                                children: [new TextRun({
                                    text: `${prefix}${line.text}`,
                                    size: line.level === 1 ? 36 : line.level === 2 ? 30 : line.level === 3 ? 26 : 24,
                                    bold: line.level > 0
                                })],
                                spacing: { after: line.level > 0 ? 240 : 180 }
                            }));
                        }
                    }
                }
            }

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
        const blocks = await this.parseDraftContentToBlocks(draftContent);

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

            if (blocks.length === 0) {
                doc.fontSize(12).text("无可导出的内容", { lineGap: 4 });
            }

            for (const block of blocks) {
                if (block.type === "image") {
                    try {
                        doc.image(block.buffer, {
                            fit: [doc.page.width - doc.page.margins.left - doc.page.margins.right, 500],
                            align: 'center',
                            valign: 'center'
                        });
                        doc.moveDown(1);
                    } catch (err) {
                        console.warn("[ExportService] Failed to insert image to PDF:", err);
                    }
                } else {
                    for (const line of block.lines) {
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
                }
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

    private async parseDraftContentToBlocks(draftContent: string): Promise<ExportBlock[]> {
        const blocks: ExportBlock[] = [];
        const content = (draftContent ?? "")
            .replace(/\r\n/g, "\n")
            .replace(/^__DRAFT_READY__.*$/gm, "")
            .replace(/^__DOC_ID__:.*$/gm, "")
            .replace(/^__INTENT__:.*$/gm, "")
            .replace(/^__VFS_FILES__:.*$/gm, "")
            .replace(/<mark\s+risk="(?:safe|warn|danger)">([\s\S]*?)<\/mark>/g, "$1")
            .trim();

        const sections = content.split(/(```mermaid\n[\s\S]*?\n```)/gi);

        for (const section of sections) {
            if (section.toLowerCase().startsWith("```mermaid")) {
                const mermaidCode = section.replace(/^```mermaid\n/i, "").replace(/\n```$/i, "").trim();
                try {
                    const response = await fetch("https://kroki.io/mermaid/png", {
                        method: "POST",
                        headers: { "Content-Type": "text/plain" },
                        body: mermaidCode
                    });
                    if (response.ok) {
                        const arrayBuffer = await response.arrayBuffer();
                        const buffer = Buffer.from(arrayBuffer);
                        const dims = this.getPngDimensions(buffer);
                        if (dims) {
                            blocks.push({
                                type: "image",
                                buffer,
                                width: dims.width,
                                height: dims.height
                            });
                            continue;
                        }
                    }
                    console.warn(`[ExportService] Kroki returned ${response.status} or invalid PNG`);
                } catch (err) {
                    console.warn("[ExportService] Kroki fetch failed:", err);
                }
                // Fallback: render as text
                blocks.push({ type: "text", lines: this.toExportLines(section) });
            } else {
                const lines = this.toExportLines(section);
                if (lines.length > 0) {
                    blocks.push({ type: "text", lines });
                }
            }
        }
        return blocks;
    }

    private getPngDimensions(buffer: Buffer): { width: number; height: number } | null {
        if (buffer.length < 24) return null;
        if (buffer.readUInt32BE(0) !== 0x89504e47) return null;
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        return { width, height };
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
            .replace(/^```(?!(mermaid))[a-zA-Z0-9_-]*\s*\n/gmi, "")
            .replace(/^```\s*$/gm, "")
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
