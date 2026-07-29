import { Injectable, InternalServerErrorException } from "@nestjs/common";
import { Document, Packer, Paragraph, TextRun, ImageRun } from "docx";
import PDFDocument = require("pdfkit");
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { TranslationLayoutBlock } from "@flowmind/contracts";
import { globalSubprocessLimiter } from "../../common/subprocess-limiter";
import { DocumentsService } from "./documents.service";

type ExportLine = {
    text: string;
    level: 0 | 1 | 2 | 3;
    bullet: boolean;
};

export type ExportBlock = 
    | { type: "text"; lines: ExportLine[] }
    | { type: "image"; buffer: Buffer; width: number; height: number }
    | { type: "page_break" };

export type PatentOfficeExportFormat = "USPTO" | "EPO" | "JPO" | "KIPO";

export interface ExportOptions {
    patentOffice?: PatentOfficeExportFormat;
    translationLayoutDocId?: string;
    translationTargets?: Record<string, string>;
    translationBlockTargets?: Record<string, string>;
}

export type TranslationLayoutExportOptions = Pick<
    ExportOptions,
    "translationLayoutDocId" | "translationTargets" | "translationBlockTargets"
>;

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

type PatentOfficeExportConfig = {
    label: string;
    filingLanguage: string;
    pageSize: "LETTER" | "A4";
    docxPageSize: { width: number; height: number };
    margins: { top: number; right: number; bottom: number; left: number };
    pdfMargin: number;
    title: string;
    advisory: string;
    headingMap: Record<string, string>;
    requiredHeadings: string[];
};

const LETTER_DOCX_SIZE = { width: 12240, height: 15840 };
const A4_DOCX_SIZE = { width: 11906, height: 16838 };

const PATENT_OFFICE_CONFIGS: Record<PatentOfficeExportFormat, PatentOfficeExportConfig> = {
    USPTO: {
        label: "USPTO",
        filingLanguage: "English",
        pageSize: "LETTER",
        docxPageSize: LETTER_DOCX_SIZE,
        margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
        pdfMargin: 72,
        title: "Patent Application Draft - USPTO Review Format",
        advisory: "Review format based on USPTO application parts: specification, claims, abstract, and drawings. Attorney review is required before official filing.",
        headingMap: {
            "title": "TITLE",
            "发明名称": "TITLE",
            "technical field": "TECHNICAL FIELD",
            "技术领域": "TECHNICAL FIELD",
            "background": "BACKGROUND",
            "background art": "BACKGROUND",
            "背景技术": "BACKGROUND",
            "summary": "SUMMARY",
            "summary of the invention": "SUMMARY",
            "发明内容": "SUMMARY",
            "brief description of the drawings": "BRIEF DESCRIPTION OF THE DRAWINGS",
            "附图说明": "BRIEF DESCRIPTION OF THE DRAWINGS",
            "detailed description": "DETAILED DESCRIPTION",
            "detailed description of the invention": "DETAILED DESCRIPTION",
            "具体实施方式": "DETAILED DESCRIPTION",
            "claims": "CLAIMS",
            "权利要求": "CLAIMS",
            "权利要求书": "CLAIMS",
            "abstract": "ABSTRACT",
            "摘要": "ABSTRACT",
            "drawings": "DRAWINGS",
            "附图": "DRAWINGS",
        },
        requiredHeadings: ["TITLE", "TECHNICAL FIELD", "BACKGROUND", "SUMMARY", "BRIEF DESCRIPTION OF THE DRAWINGS", "DETAILED DESCRIPTION", "CLAIMS", "ABSTRACT"],
    },
    EPO: {
        label: "EPO",
        filingLanguage: "English",
        pageSize: "A4",
        docxPageSize: A4_DOCX_SIZE,
        margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
        pdfMargin: 57,
        title: "European Patent Application Draft - EPO Review Format",
        advisory: "Review format based on EPO application parts: request, description, claims, drawings, and abstract. Request forms and formal filing checks remain outside this generated draft.",
        headingMap: {
            "title": "TITLE",
            "发明名称": "TITLE",
            "description": "DESCRIPTION",
            "说明书": "DESCRIPTION",
            "technical field": "TECHNICAL FIELD",
            "技术领域": "TECHNICAL FIELD",
            "background": "BACKGROUND ART",
            "background art": "BACKGROUND ART",
            "背景技术": "BACKGROUND ART",
            "summary": "SUMMARY OF THE INVENTION",
            "summary of the invention": "SUMMARY OF THE INVENTION",
            "发明内容": "SUMMARY OF THE INVENTION",
            "brief description of the drawings": "BRIEF DESCRIPTION OF DRAWINGS",
            "附图说明": "BRIEF DESCRIPTION OF DRAWINGS",
            "detailed description": "DETAILED DESCRIPTION OF EMBODIMENTS",
            "具体实施方式": "DETAILED DESCRIPTION OF EMBODIMENTS",
            "claims": "CLAIMS",
            "权利要求": "CLAIMS",
            "权利要求书": "CLAIMS",
            "abstract": "ABSTRACT",
            "摘要": "ABSTRACT",
            "drawings": "DRAWINGS",
            "附图": "DRAWINGS",
        },
        requiredHeadings: ["TITLE", "DESCRIPTION", "CLAIMS", "ABSTRACT", "DRAWINGS"],
    },
    JPO: {
        label: "JPO",
        filingLanguage: "Japanese",
        pageSize: "A4",
        docxPageSize: A4_DOCX_SIZE,
        margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
        pdfMargin: 57,
        title: "特許出願書類ドラフト - JPO確認用形式",
        advisory: "JPO向け確認用の構成です。願書、明細書、特許請求の範囲、図面、要約書の正式提出要件は代理人確認が必要です。",
        headingMap: {
            "title": "【発明の名称】",
            "发明名称": "【発明の名称】",
            "technical field": "【技術分野】",
            "技术领域": "【技術分野】",
            "background": "【背景技術】",
            "background art": "【背景技術】",
            "背景技术": "【背景技術】",
            "summary": "【発明の概要】",
            "summary of the invention": "【発明の概要】",
            "发明内容": "【発明の概要】",
            "brief description of the drawings": "【図面の簡単な説明】",
            "附图说明": "【図面の簡単な説明】",
            "detailed description": "【発明を実施するための形態】",
            "detailed description of the invention": "【発明を実施するための形態】",
            "具体实施方式": "【発明を実施するための形態】",
            "claims": "【特許請求の範囲】",
            "权利要求": "【特許請求の範囲】",
            "权利要求书": "【特許請求の範囲】",
            "abstract": "【要約】",
            "摘要": "【要約】",
            "drawings": "【図面】",
            "附图": "【図面】",
        },
        requiredHeadings: ["【発明の名称】", "【技術分野】", "【背景技術】", "【発明の概要】", "【図面の簡単な説明】", "【発明を実施するための形態】", "【特許請求の範囲】", "【要約】"],
    },
    KIPO: {
        label: "KIPO",
        filingLanguage: "Korean",
        pageSize: "A4",
        docxPageSize: A4_DOCX_SIZE,
        margins: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
        pdfMargin: 57,
        title: "특허출원명세서 초안 - KIPO 검토용 형식",
        advisory: "KIPO 검토용 구성입니다. 명세서, 청구범위, 필요한 도면 및 요약서의 공식 제출 요건은 대리인 확인이 필요합니다.",
        headingMap: {
            "title": "발명의 명칭",
            "发明名称": "발명의 명칭",
            "technical field": "기술분야",
            "技术领域": "기술분야",
            "background": "배경기술",
            "background art": "배경기술",
            "背景技术": "배경기술",
            "summary": "발명의 내용",
            "summary of the invention": "발명의 내용",
            "发明内容": "발명의 내용",
            "brief description of the drawings": "도면의 간단한 설명",
            "附图说明": "도면의 간단한 설명",
            "detailed description": "발명의 실시를 위한 구체적인 내용",
            "detailed description of the invention": "발명의 실시를 위한 구체적인 내용",
            "具体实施方式": "발명의 실시를 위한 구체적인 내용",
            "claims": "청구범위",
            "权利要求": "청구범위",
            "权利要求书": "청구범위",
            "abstract": "요약서",
            "摘要": "요약서",
            "drawings": "도면",
            "附图": "도면",
        },
        requiredHeadings: ["발명의 명칭", "기술분야", "배경기술", "발명의 내용", "도면의 간단한 설명", "발명의 실시를 위한 구체적인 내용", "청구범위", "요약서"],
    },
};

@Injectable()
export class ExportService {
    constructor(private readonly documentsService: DocumentsService) {}

    async onModuleInit() {}

    async exportDocx(caseId: string, draftContent: string, options: ExportOptions = {}): Promise<Buffer> {
        try {
            const config = this.resolvePatentOfficeConfig(options.patentOffice);
            const blocks = await this.parseDraftContentToBlocks(draftContent, config, options);
            const paragraphs: Paragraph[] = [];

            if (config) {
                paragraphs.push(...this.buildPatentOfficeDocxHeader(config));
            }

            if (blocks.length === 0 && !config) {
                paragraphs.push(new Paragraph({
                    children: [new TextRun({ text: "无可导出的内容", size: 24 })],
                }));
            } else {
                for (const block of blocks) {
                    if (block.type === "page_break") {
                        paragraphs.push(new Paragraph({
                            children: [],
                            pageBreakBefore: true,
                            spacing: { after: 0 },
                        }));
                    } else if (block.type === "image") {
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
                                spacing: config
                                    ? { after: line.level > 0 ? 240 : 180, line: 360 }
                                    : { after: line.level > 0 ? 240 : 180 }
                            }));
                        }
                    }
                }
            }

            const doc = new Document({
                sections: [{
                    properties: config
                        ? {
                            page: {
                                size: config.docxPageSize,
                                margin: config.margins,
                            },
                        }
                        : {},
                    children: paragraphs,
                }],
            });

            const buf = await Packer.toBuffer(doc);
            return Buffer.from(buf);
        } catch (error) {
            console.error("[ExportService] Failed to generate Word document:", error);
            throw new InternalServerErrorException("Failed to generate DOCX");
        }
    }

    async exportPdf(caseId: string, draftContent: string, options: ExportOptions = {}): Promise<Buffer> {
        try {
            const officePdf = await this.tryExportPdfViaLibreOffice(caseId, draftContent, options);
            if (officePdf) return officePdf;

            console.warn("[ExportService] LibreOffice PDF conversion unavailable; falling back to pdfkit.");
            return await this.exportPdfWithPdfKit(caseId, draftContent, options);
        } catch (error) {
            console.error("[ExportService] Failed to generate PDF:", error);
            throw new InternalServerErrorException("Failed to generate PDF");
        }
    }

    private async tryExportPdfViaLibreOffice(caseId: string, draftContent: string, options: ExportOptions): Promise<Buffer | null> {
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "flowmind-export-"));
        const inputPath = path.join(tempDir, "flowmind-export.docx");
        const outputPath = path.join(tempDir, "flowmind-export.pdf");
        const profileDir = path.join(tempDir, "lo-profile");
        let lastError: unknown = null;

        try {
            await fs.promises.mkdir(profileDir, { recursive: true });
            await fs.promises.writeFile(inputPath, await this.exportDocx(caseId, draftContent, options));

            for (const binary of LIBREOFFICE_BINARIES) {
                try {
                    await globalSubprocessLimiter.run(binary, () =>
                        execFileAsync(binary, [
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
                        })
                    );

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

    private async exportPdfWithPdfKit(caseId: string, draftContent: string, options: ExportOptions = {}): Promise<Buffer> {
        const config = this.resolvePatentOfficeConfig(options.patentOffice);
        const blocks = await this.parseDraftContentToBlocks(draftContent, config, options);

        return await new Promise<Buffer>((resolve, reject) => {
            const doc = new PDFDocument({
                size: config?.pageSize ?? "A4",
                margin: config?.pdfMargin ?? 54,
                autoFirstPage: true,
                info: {
                    Title: config ? `${config.label} Patent Application Draft ${caseId}` : `FlowMind Export ${caseId}`,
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

            if (config) {
                this.writePatentOfficePdfHeader(doc, config);
            }

            if (blocks.length === 0 && !config) {
                doc.fontSize(12).text("无可导出的内容", { lineGap: 4 });
            }

            for (const block of blocks) {
                if (block.type === "page_break") {
                    doc.addPage();
                } else if (block.type === "image") {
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

    private resolvePatentOfficeConfig(patentOffice?: PatentOfficeExportFormat | string | null): PatentOfficeExportConfig | null {
        const key = String(patentOffice || "").trim().toUpperCase();
        if (key === "USPTO" || key === "EPO" || key === "JPO" || key === "KIPO") return PATENT_OFFICE_CONFIGS[key];
        return null;
    }

    private buildPatentOfficeDocxHeader(config: PatentOfficeExportConfig): Paragraph[] {
        return [
            new Paragraph({
                children: [new TextRun({ text: config.title, size: 32, bold: true })],
                spacing: { after: 160 },
            }),
            new Paragraph({
                children: [new TextRun({ text: `Office: ${config.label} | Filing language: ${config.filingLanguage}`, size: 22, bold: true })],
                spacing: { after: 120 },
            }),
            new Paragraph({
                children: [new TextRun({ text: config.advisory, size: 20, italics: true })],
                spacing: { after: 300 },
            }),
        ];
    }

    private writePatentOfficePdfHeader(doc: any, config: PatentOfficeExportConfig) {
        doc.fontSize(16).text(config.title, { lineGap: 4 });
        doc.moveDown(0.4);
        doc.fontSize(10).text(`Office: ${config.label} | Filing language: ${config.filingLanguage}`, { lineGap: 3 });
        doc.moveDown(0.3);
        doc.fontSize(9).fillColor("#6b7280").text(config.advisory, { lineGap: 3 });
        doc.fillColor("#1f2937");
        doc.moveDown(1);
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

    private async parseDraftContentToBlocks(
        draftContent: string,
        config: PatentOfficeExportConfig | null = null,
        options: ExportOptions = {},
    ): Promise<ExportBlock[]> {
        if (
            options.translationLayoutDocId
            && (options.translationTargets || options.translationBlockTargets)
        ) {
            const translationBlocks = await this.buildTranslationLayoutExportBlocks(options);
            if (translationBlocks.length > 0) return translationBlocks;
        }

        const blocks: ExportBlock[] = [];
        const content = this.prepareDraftContentForExport(draftContent, config)
            .replace(/\r\n/g, "\n")
            .replace(/^__DRAFT_READY__.*$/gm, "")
            .replace(/^__DOC_ID__:.*$/gm, "")
            .replace(/^__INTENT__:.*$/gm, "")
            .replace(/^__VFS_FILES__:.*$/gm, "")
            .replace(/^__VFS_REF__:.*$/gm, "")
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
                blocks.push({ type: "text", lines: this.toExportLines(section, config) });
            } else {
                const lines = this.toExportLines(section, config);
                if (lines.length > 0) {
                    blocks.push({ type: "text", lines });
                }
            }
        }
        return blocks;
    }

    private async buildTranslationLayoutExportBlocks(options: ExportOptions): Promise<ExportBlock[]> {
        const docId = options.translationLayoutDocId;
        if (!docId) return [];
        const layout = await this.documentsService.getDocumentTranslationLayout(docId);
        if (!layout) return [];
        const targets = options.translationTargets || {};
        const blockTargets = options.translationBlockTargets || {};
        const targetForBlock = (block: TranslationLayoutBlock) =>
            (block.segmentId ? targets[block.segmentId] : undefined)
            ?? blockTargets[block.id];
        const hasTargetForBlock = (block: TranslationLayoutBlock) =>
            typeof targetForBlock(block) === "string";
        const blocks: ExportBlock[] = [];
        const mediaKinds = new Set<TranslationLayoutBlock["kind"]>(["figure", "formula", "barcode"]);

        const orderedPages = [...layout.pages].sort((left, right) => left.pageNumber - right.pageNumber);
        for (const [pageIndex, page] of orderedPages.entries()) {
            const orderedBlocks = [...page.blocks].sort((left, right) => left.readingOrder - right.readingOrder);
            const translatedBlocks = orderedBlocks.filter(hasTargetForBlock);
            const mediaBlocks = orderedBlocks.filter(block => mediaKinds.has(block.kind));
            const figureTextBlocks = translatedBlocks.filter(block => block.kind === "figure_text");
            const proseBlocks = translatedBlocks.filter(block => block.kind !== "figure_text");
            const useFullPageFigureFallback =
                mediaBlocks.length === 0 && figureTextBlocks.length > 0 && proseBlocks.length === 0;

            const header = await this.readExportImage(
                () => this.documentsService.renderDocumentLayoutPageBandImage(
                    docId,
                    page.pageNumber,
                    "header",
                ),
                `page ${page.pageNumber} header`,
            );
            if (header) blocks.push(header);

            if (useFullPageFigureFallback) {
                const pageImage = await this.readExportImage(
                    () => this.documentsService.renderTranslatedDocumentLayoutPageImage(
                        docId,
                        page.pageNumber,
                        targets,
                        blockTargets,
                    ),
                    `page ${page.pageNumber}`,
                );
                if (pageImage) blocks.push(pageImage);
            }

            for (const block of orderedBlocks) {
                if (mediaKinds.has(block.kind)) {
                    const image = await this.readExportImage(
                        () => this.documentsService.renderTranslatedDocumentLayoutBlockImage(
                            docId,
                            page.pageNumber,
                            block.id,
                            targets,
                            blockTargets,
                        ),
                        `page ${page.pageNumber} block ${block.id}`,
                    );
                    if (image) blocks.push(image);
                    continue;
                }
                if (block.kind === "figure_text" && (mediaBlocks.length > 0 || useFullPageFigureFallback)) {
                    continue;
                }

                const target = targetForBlock(block);
                if (typeof target !== "string") continue;
                const lines = this.toExportLines(target);
                if (lines.length > 0) blocks.push({ type: "text", lines });
            }

            const footer = await this.readExportImage(
                () => this.documentsService.renderDocumentLayoutPageBandImage(
                    docId,
                    page.pageNumber,
                    "footer",
                ),
                `page ${page.pageNumber} footer`,
            );
            if (footer) blocks.push(footer);
            if (pageIndex < orderedPages.length - 1) blocks.push({ type: "page_break" });
        }

        return blocks;
    }

    private async readExportImage(
        resolvePath: () => Promise<string>,
        label: string,
    ): Promise<Extract<ExportBlock, { type: "image" }> | null> {
        try {
            const imagePath = await resolvePath();
            const buffer = await fs.promises.readFile(imagePath);
            const dimensions = this.getPngDimensions(buffer);
            if (!dimensions) throw new Error("Rendered media is not a valid PNG");
            return {
                type: "image",
                buffer,
                width: dimensions.width,
                height: dimensions.height,
            };
        } catch (error) {
            console.warn(`[ExportService] Failed to preserve ${label}:`, error);
            return null;
        }
    }

    private getPngDimensions(buffer: Buffer): { width: number; height: number } | null {
        if (buffer.length < 24) return null;
        if (buffer.readUInt32BE(0) !== 0x89504e47) return null;
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        return { width, height };
    }

    private prepareDraftContentForExport(draftContent: string, config: PatentOfficeExportConfig | null): string {
        const content = draftContent ?? "";
        if (!config) return content;
        const text = content.trim();
        if (!text) {
            return config.requiredHeadings.map(heading => `# ${heading}\n`).join("\n");
        }

        const hasHeading = /^#{1,3}\s+.+$/m.test(text) || config.requiredHeadings.some(heading => text.includes(heading));
        if (hasHeading) return text;
        return `# ${config.requiredHeadings[0] ?? "TITLE"}\n\n${text}`;
    }

    private toExportLines(content: string, config: PatentOfficeExportConfig | null = null): ExportLine[] {
        const cleaned = this.cleanExportContent(content);
        return cleaned
            .split("\n")
            .map(raw => this.parseExportLine(raw, config))
            .filter(line => line.text.trim().length > 0);
    }

    private parseExportLine(rawLine: string, config: PatentOfficeExportConfig | null = null): ExportLine {
        const trimmed = rawLine.trim();
        const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
            return {
                text: this.normalizePatentHeading(this.cleanInlineMarkdown(heading[2] ?? ""), config),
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
            text: this.normalizePatentHeading(this.cleanInlineMarkdown(trimmed), config),
            level: 0,
            bullet: false,
        };
    }

    private normalizePatentHeading(text: string, config: PatentOfficeExportConfig | null): string {
        if (!config) return text;
        const normalized = text
            .replace(/^【(.+)】$/, "$1")
            .replace(/[:：]$/g, "")
            .trim()
            .toLowerCase();
        return config.headingMap[normalized] ?? text;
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
