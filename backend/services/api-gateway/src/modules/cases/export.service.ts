import { Injectable, InternalServerErrorException } from "@nestjs/common";
import {
    AlignmentType,
    BorderStyle,
    ColumnBreak,
    Document,
    Footer,
    Header,
    ImageRun,
    Packer,
    Paragraph,
    SectionType,
    Table,
    TableCell,
    TableLayoutType,
    TableRow,
    TextRun,
    VerticalAlign,
    WidthType,
} from "docx";
import PDFDocument = require("pdfkit");
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
    resolveTranslationLayoutColumnPlan,
    resolveTranslationLayoutPageBand,
    resolveTranslationLayoutPrimaryMediaBlocks,
    resolveTranslationLayoutVisualBox,
    type TranslationLayoutBlock,
} from "@flowmind/contracts";
import { globalSubprocessLimiter } from "../../common/subprocess-limiter";
import { DocumentsService } from "./documents.service";

type ExportLine = {
    text: string;
    level: 0 | 1 | 2 | 3;
    bullet: boolean;
};

type ExportTableCell = {
    text: string;
    rowIndex: number;
    columnIndex: number;
    rowSpan: number;
    columnSpan: number;
    align?: "left" | "center" | "right";
    bold?: boolean;
    italic?: boolean;
    fontScale?: "xs" | "sm" | "md" | "lg" | "xl";
};

export type ExportBlock = 
    | { type: "text"; lines: ExportLine[]; layoutBlock?: TranslationLayoutBlock }
    | { type: "table"; cells: ExportTableCell[]; rowCount: number; columnCount: number; columnWidths: number[] }
    | { type: "image"; buffer: Buffer; width: number; height: number }
    | { type: "column_start" }
    | { type: "column_break" }
    | { type: "column_end" }
    | { type: "page_break" };

type ExportBandItem =
    | { type: "text"; block: TranslationLayoutBlock; text: string }
    | { type: "image"; block: TranslationLayoutBlock; buffer: Buffer; width: number; height: number };

type TranslationLayoutExportPage = {
    pageNumber: number;
    headerItems: ExportBandItem[];
    footerItems: ExportBandItem[];
    body: ExportBlock[];
    bodyColumnCount: 1 | 2;
};

type SourcePageDensity = "standard" | "dense" | "very_dense";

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
const DOCX_TRANSLATION_FONT = "Times New Roman";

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
            const translationPages = await this.buildTranslationLayoutExportPages(options);
            if (translationPages.length > 0) {
                const sections = translationPages.map((page, index) => ({
                    properties: {
                        type: index === 0 ? undefined : SectionType.NEXT_PAGE,
                        page: {
                            size: A4_DOCX_SIZE,
                            margin: {
                                top: 900,
                                right: 720,
                                bottom: 900,
                                left: 720,
                                header: 280,
                                footer: 280,
                            },
                        },
                        ...(page.bodyColumnCount === 2
                            ? { column: { count: 2, space: 420, equalWidth: true } }
                            : {}),
                    },
                    ...(page.headerItems.length > 0
                        ? { headers: { default: new Header({ children: this.buildDocxBandChildren(page.headerItems, "header") }) } }
                        : {}),
                    ...(page.footerItems.length > 0
                        ? { footers: { default: new Footer({ children: this.buildDocxBandChildren(page.footerItems, "footer") }) } }
                        : {}),
                    children: this.buildDocxChildren(
                        page.body,
                        null,
                        this.resolveSourcePageDensity(page.body),
                    ),
                }));
                const document = new Document({
                    sections,
                    features: { updateFields: true },
                });
                return Buffer.from(await Packer.toBuffer(document));
            }

            const blocks = await this.parseDraftContentToBlocks(draftContent, config, options);
            const children: Array<Paragraph | Table> = [];

            if (config) {
                children.push(...this.buildPatentOfficeDocxHeader(config));
            }

            if (blocks.length === 0 && !config) {
                children.push(new Paragraph({
                    children: [new TextRun({ text: "无可导出的内容", size: 24 })],
                }));
            } else {
                children.push(...this.buildDocxChildren(blocks, config));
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
                    children,
                }],
            });

            const buf = await Packer.toBuffer(doc);
            return Buffer.from(buf);
        } catch (error) {
            console.error("[ExportService] Failed to generate Word document:", error);
            throw new InternalServerErrorException("Failed to generate DOCX");
        }
    }

    private buildDocxChildren(
        blocks: readonly ExportBlock[],
        config: PatentOfficeExportConfig | null = null,
        sourcePageDensity: SourcePageDensity | null = null,
    ): Array<Paragraph | Table> {
        const children: Array<Paragraph | Table> = [];
        const compactSourcePage = sourcePageDensity !== null;
        const bodySize = sourcePageDensity === "very_dense"
            ? 14
            : sourcePageDensity === "dense"
            ? 16
            : 18;
        const headingSizes = sourcePageDensity === "very_dense"
            ? { 1: 18, 2: 16, 3: 15 }
            : sourcePageDensity === "dense"
            ? { 1: 20, 2: 18, 3: 17 }
            : { 1: 22, 2: 20, 3: 19 };
        const compactLine = sourcePageDensity === "very_dense"
            ? 165
            : sourcePageDensity === "dense"
            ? 190
            : 220;
        const compactAfter = sourcePageDensity === "very_dense"
            ? { heading: 34, body: 12 }
            : sourcePageDensity === "dense"
            ? { heading: 50, body: 22 }
            : { heading: 70, body: 36 };
        for (const block of blocks) {
            if (block.type === "column_start" || block.type === "column_end") continue;
            if (block.type === "column_break") {
                children.push(new Paragraph({
                    children: [new ColumnBreak()],
                    spacing: { after: 0, before: 0 },
                }));
                continue;
            }
            if (block.type === "page_break") {
                children.push(new Paragraph({
                    children: [],
                    pageBreakBefore: true,
                    spacing: { after: 0 },
                }));
                continue;
            }
            if (block.type === "image") {
                const maxWidth = 550;
                const scale = block.width > maxWidth ? maxWidth / block.width : 1;
                children.push(new Paragraph({
                    children: [new ImageRun({
                        data: block.buffer,
                        type: "png",
                        transformation: {
                            width: Math.max(1, Math.floor(block.width * scale)),
                            height: Math.max(1, Math.floor(block.height * scale)),
                        },
                    })],
                    spacing: { after: compactSourcePage ? 60 : 180 },
                }));
                continue;
            }
            if (block.type === "table") {
                children.push(this.buildDocxTable(block, sourcePageDensity));
                continue;
            }
            for (const line of block.lines) {
                const prefix = line.bullet ? "• " : "";
                const style = block.layoutBlock?.style;
                children.push(new Paragraph({
                    alignment: this.docxAlignment(style?.align),
                    children: [new TextRun({
                        text: `${prefix}${line.text}`,
                        font: compactSourcePage ? DOCX_TRANSLATION_FONT : undefined,
                        size: compactSourcePage
                            ? style?.fontScale
                                ? this.resolveDocxFontScaleSize(style.fontScale, bodySize)
                                : line.level === 1
                                ? headingSizes[1]
                                : line.level === 2
                                ? headingSizes[2]
                                : line.level === 3
                                ? headingSizes[3]
                                : bodySize
                            : line.level === 1 ? 36 : line.level === 2 ? 30 : line.level === 3 ? 26 : 24,
                        bold: style?.bold ?? line.level > 0,
                        italics: style?.italic,
                    })],
                    spacing: compactSourcePage
                        ? {
                            after: line.level > 0 ? compactAfter.heading : compactAfter.body,
                            line: compactLine,
                        }
                        : config
                        ? { after: line.level > 0 ? 240 : 180, line: 360 }
                        : { after: line.level > 0 ? 240 : 140 },
                }));
            }
        }
        return children;
    }

    private buildDocxTable(
        block: Extract<ExportBlock, { type: "table" }>,
        sourcePageDensity: SourcePageDensity | null = null,
    ): Table {
        const compactSourcePage = sourcePageDensity !== null;
        const tableTextSize = sourcePageDensity === "very_dense"
            ? 14
            : sourcePageDensity === "dense"
            ? 16
            : 18;
        const border = { style: BorderStyle.SINGLE, size: 4, color: "5B625D" };
        const occupied = new Set<string>();
        const rows: TableRow[] = [];
        for (let rowIndex = 0; rowIndex < block.rowCount; rowIndex += 1) {
            const cells: TableCell[] = [];
            let columnIndex = 0;
            while (columnIndex < block.columnCount) {
                if (occupied.has(`${rowIndex}:${columnIndex}`)) {
                    columnIndex += 1;
                    continue;
                }
                const cell = block.cells.find(candidate =>
                    candidate.rowIndex === rowIndex && candidate.columnIndex === columnIndex
                );
                if (!cell) {
                    cells.push(new TableCell({
                        width: { size: block.columnWidths[columnIndex] || 900, type: WidthType.DXA },
                        verticalAlign: VerticalAlign.CENTER,
                        children: [new Paragraph({ children: [] })],
                    }));
                    columnIndex += 1;
                    continue;
                }
                for (let rowOffset = 0; rowOffset < cell.rowSpan; rowOffset += 1) {
                    for (let columnOffset = 0; columnOffset < cell.columnSpan; columnOffset += 1) {
                        if (rowOffset === 0 && columnOffset === 0) continue;
                        occupied.add(`${rowIndex + rowOffset}:${columnIndex + columnOffset}`);
                    }
                }
                const cellWidth = block.columnWidths
                    .slice(columnIndex, columnIndex + cell.columnSpan)
                    .reduce((sum, width) => sum + width, 0);
                cells.push(new TableCell({
                    width: { size: cellWidth || 900, type: WidthType.DXA },
                    columnSpan: cell.columnSpan,
                    rowSpan: cell.rowSpan,
                    verticalAlign: VerticalAlign.CENTER,
                    margins: compactSourcePage
                        ? { top: 50, bottom: 50, left: 70, right: 70 }
                        : { top: 90, bottom: 90, left: 110, right: 110 },
                    children: [new Paragraph({
                        alignment: this.docxAlignment(cell.align),
                        children: [new TextRun({
                            text: cell.text,
                            font: compactSourcePage ? DOCX_TRANSLATION_FONT : undefined,
                            size: compactSourcePage
                                ? this.resolveDocxFontScaleSize(cell.fontScale, tableTextSize)
                                : 20,
                            bold: cell.bold,
                            italics: cell.italic,
                        })],
                        spacing: { after: 0 },
                    })],
                }));
                columnIndex += cell.columnSpan;
            }
            rows.push(new TableRow({
                children: cells,
                cantSplit: true,
                tableHeader: rowIndex === 0,
            }));
        }
        return new Table({
            rows,
            width: { size: 100, type: WidthType.PERCENTAGE },
            columnWidths: block.columnWidths,
            layout: TableLayoutType.FIXED,
            borders: {
                top: border,
                bottom: border,
                left: border,
                right: border,
                insideHorizontal: border,
                insideVertical: border,
            },
        });
    }

    private resolveSourcePageDensity(blocks: readonly ExportBlock[]): SourcePageDensity {
        let textLength = 0;
        let paragraphCount = 0;
        for (const block of blocks) {
            if (block.type === "text") {
                paragraphCount += block.lines.length;
                textLength += block.lines.reduce((sum, line) => sum + line.text.length, 0);
                continue;
            }
            if (block.type === "table") {
                paragraphCount += block.cells.length;
                textLength += block.cells.reduce((sum, cell) => sum + cell.text.length, 0);
            }
        }

        // Translated Latin text expands substantially compared with compact CJK source pages.
        // Tighten only the source pages whose translated content would otherwise spill into a
        // header/footer-less continuation page; ordinary pages retain the normal compact style.
        if (textLength > 8_000 || (textLength > 7_400 && paragraphCount > 24)) {
            return "very_dense";
        }
        if (textLength > 7_000) {
            return "dense";
        }
        return "standard";
    }

    private buildDocxBandChildren(
        items: readonly ExportBandItem[],
        band: "header" | "footer",
    ): Array<Paragraph | Table> {
        if (items.length === 0) return [new Paragraph({ children: [] })];
        const sorted = [...items].sort((left, right) => {
            const leftBox = resolveTranslationLayoutVisualBox(left.block);
            const rightBox = resolveTranslationLayoutVisualBox(right.block);
            if (leftBox[0] !== rightBox[0]) return leftBox[0] - rightBox[0];
            return leftBox[1] - rightBox[1];
        });
        const rows: ExportBandItem[][] = [];
        for (const item of sorted) {
            const box = resolveTranslationLayoutVisualBox(item.block);
            const centerY = (box[0] + box[2]) / 2;
            const row = rows.find(candidate => {
                const rowBoxes = candidate.map(entry => resolveTranslationLayoutVisualBox(entry.block));
                const rowTop = Math.min(...rowBoxes.map(entry => entry[0]));
                const rowBottom = Math.max(...rowBoxes.map(entry => entry[2]));
                const rowCenter = (rowTop + rowBottom) / 2;
                const overlap = Math.min(rowBottom, box[2]) - Math.max(rowTop, box[0]);
                return overlap > 0 || Math.abs(centerY - rowCenter) <= Math.max(18, (rowBottom - rowTop) * 0.6);
            });
            if (row) row.push(item);
            else rows.push([item]);
        }

        const invisibleBorder = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
        return rows.map((row, rowIndex) => {
            const ordered = row.slice().sort((left, right) =>
                resolveTranslationLayoutVisualBox(left.block)[1]
                - resolveTranslationLayoutVisualBox(right.block)[1]
            );
            const weights = ordered.map(item => {
                const box = resolveTranslationLayoutVisualBox(item.block);
                const geometricWidth = Math.max(20, box[3] - box[1]);
                if (item.type === "image") return geometricWidth;
                const longestLine = item.text
                    .split("\n")
                    .reduce((max, line) => Math.max(max, line.trim().length), 0);
                return Math.max(geometricWidth, Math.min(1000, Math.max(60, longestLine * 10)));
            });
            const minimumWidths = ordered.map(item => item.type === "image" ? 420 : 600);
            const remainingWidth = Math.max(0, 9000 - minimumWidths.reduce((sum, width) => sum + width, 0));
            const totalWeight = Math.max(1, weights.reduce((sum, weight) => sum + weight, 0));
            const columnWidths = ordered.length === 1
                ? [9000]
                : weights.map((weight, index) =>
                    (minimumWidths[index] ?? 600) + Math.round((weight / totalWeight) * remainingWidth)
                );
            const widthDrift = 9000 - columnWidths.reduce((sum, width) => sum + width, 0);
            const lastColumnIndex = columnWidths.length - 1;
            if (lastColumnIndex >= 0) {
                columnWidths[lastColumnIndex] = (columnWidths[lastColumnIndex] ?? 0) + widthDrift;
            }
            const cells = ordered.map((item, slotIndex) => {
                const paragraph = item.type === "image"
                        ? (() => {
                            const cellWidthPx = Math.max(24, (columnWidths[slotIndex] || 900) / 15);
                            const scale = Math.min(1, cellWidthPx / Math.max(1, item.width));
                            return new Paragraph({
                                alignment: this.docxAlignment(item.block.style?.align),
                                children: [new ImageRun({
                                    data: item.buffer,
                                    type: "png",
                                    transformation: {
                                        width: Math.max(1, Math.floor(item.width * scale)),
                                        height: Math.max(1, Math.floor(item.height * scale)),
                                    },
                                })],
                                spacing: { after: 0 },
                            });
                        })()
                        : new Paragraph({
                            alignment: this.docxAlignment(item.block.style?.align),
                            children: [new TextRun({
                                text: item.text,
                                font: DOCX_TRANSLATION_FONT,
                                size: this.resolveDocxFontScaleSize(
                                    item.block.style?.fontScale,
                                    band === "footer" ? 16 : 18,
                                ),
                                bold: item.block.style?.bold,
                                italics: item.block.style?.italic,
                            })],
                            spacing: { after: 0, line: 220 },
                        });
                return new TableCell({
                    width: { size: columnWidths[slotIndex] || 900, type: WidthType.DXA },
                    verticalAlign: VerticalAlign.CENTER,
                    margins: { top: 20, bottom: 20, left: 25, right: 25 },
                    children: [paragraph],
                });
            });
            const isRuleRow = band === "header" ? rowIndex === rows.length - 1 : rowIndex === 0;
            return new Table({
                rows: [new TableRow({ children: cells, cantSplit: true })],
                width: { size: 100, type: WidthType.PERCENTAGE },
                columnWidths,
                layout: TableLayoutType.FIXED,
                borders: {
                    top: band === "footer" && isRuleRow
                        ? { style: BorderStyle.SINGLE, size: 2, color: "777777" }
                        : invisibleBorder,
                    bottom: band === "header" && isRuleRow
                        ? { style: BorderStyle.SINGLE, size: 2, color: "777777" }
                        : invisibleBorder,
                    left: invisibleBorder,
                    right: invisibleBorder,
                    insideHorizontal: invisibleBorder,
                    insideVertical: invisibleBorder,
                },
            });
        });
    }

    private docxAlignment(align?: "left" | "center" | "right") {
        if (align === "center") return AlignmentType.CENTER;
        if (align === "right") return AlignmentType.RIGHT;
        return AlignmentType.LEFT;
    }

    private resolveDocxFontScaleSize(
        fontScale: "xs" | "sm" | "md" | "lg" | "xl" | undefined,
        baseSize: number,
    ): number {
        if (fontScale === "xs") return Math.max(12, baseSize - 2);
        if (fontScale === "md") return baseSize + 2;
        if (fontScale === "lg") return baseSize + 4;
        if (fontScale === "xl") return baseSize + 6;
        return baseSize;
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

            let pdfColumnMode = false;
            let pdfColumnTop = doc.y;
            let pdfLeftColumnBottom = doc.y;
            const pdfColumnGap = 18;
            for (const block of blocks) {
                if (block.type === "page_break") {
                    doc.addPage();
                    pdfColumnMode = false;
                    pdfColumnTop = doc.y;
                    pdfLeftColumnBottom = doc.y;
                } else if (block.type === "column_start") {
                    pdfColumnMode = true;
                    pdfColumnTop = doc.y;
                    pdfLeftColumnBottom = doc.y;
                    doc.x = doc.page.margins.left;
                } else if (block.type === "column_break") {
                    pdfLeftColumnBottom = doc.y;
                    const availableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
                    doc.x = doc.page.margins.left + (availableWidth + pdfColumnGap) / 2;
                    doc.y = pdfColumnTop;
                } else if (block.type === "column_end") {
                    doc.y = Math.max(pdfLeftColumnBottom, doc.y);
                    doc.x = doc.page.margins.left;
                    pdfColumnMode = false;
                } else if (block.type === "image") {
                    try {
                        const availableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
                        doc.image(block.buffer, {
                            fit: [pdfColumnMode ? (availableWidth - pdfColumnGap) / 2 : availableWidth, 500],
                            align: 'center',
                            valign: 'center'
                        });
                        doc.moveDown(1);
                    } catch (err) {
                        console.warn("[ExportService] Failed to insert image to PDF:", err);
                    }
                } else if (block.type === "table") {
                    this.writePdfTable(doc, block);
                } else {
                    for (const line of block.lines) {
                        if (!line.text.trim()) {
                            doc.moveDown(0.45);
                            continue;
                        }

                        const isLayoutText = Boolean(block.layoutBlock);
                        const fontSize = isLayoutText
                            ? line.level === 1 ? 11 : line.level === 2 ? 10 : line.level === 3 ? 9.5 : 8.5
                            : line.level === 1 ? 18 : line.level === 2 ? 15 : line.level === 3 ? 13 : 11;
                        const paragraphGap = isLayoutText ? (line.level > 0 ? 4 : 2.5) : line.level > 0 ? 8 : 5;
                        const text = line.bullet ? `• ${line.text}` : line.text;
                        const availableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

                        doc
                            .fontSize(fontSize)
                            .text(text, {
                                width: pdfColumnMode ? (availableWidth - pdfColumnGap) / 2 : availableWidth,
                                lineGap: isLayoutText ? 2 : line.level > 0 ? 6 : 4,
                                paragraphGap,
                                align: block.layoutBlock?.style?.align,
                            });
                    }
                }
            }

            doc.end();
        });
    }

    private writePdfTable(doc: PDFKit.PDFDocument, block: Extract<ExportBlock, { type: "table" }>) {
        const left = doc.page.margins.left;
        const availableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
        const sourceWidth = Math.max(1, block.columnWidths.reduce((sum, width) => sum + width, 0));
        const columnWidths = block.columnWidths.map(width => (width / sourceWidth) * availableWidth);
        const rowHeights = Array.from({ length: block.rowCount }, (_, rowIndex) => {
            const rowCells = block.cells.filter(cell => cell.rowIndex === rowIndex);
            return Math.max(
                28,
                ...rowCells.map(cell => {
                    const width = columnWidths
                        .slice(cell.columnIndex, cell.columnIndex + cell.columnSpan)
                        .reduce((sum, value) => sum + value, 0);
                    return doc.heightOfString(cell.text, { width: Math.max(20, width - 10), lineGap: 2 }) + 10;
                }),
            );
        });
        const tableHeight = rowHeights.reduce((sum, height) => sum + height, 0);
        const pageBottom = doc.page.height - doc.page.margins.bottom;
        if (doc.y + tableHeight > pageBottom && tableHeight < pageBottom - doc.page.margins.top) {
            doc.addPage();
        }
        const startY = doc.y;
        doc.save();
        doc.fontSize(9).fillColor("#1f2937").strokeColor("#5b625d").lineWidth(0.6);
        for (const cell of block.cells) {
            const x = left + columnWidths
                .slice(0, cell.columnIndex)
                .reduce((sum, width) => sum + width, 0);
            const y = startY + rowHeights
                .slice(0, cell.rowIndex)
                .reduce((sum, height) => sum + height, 0);
            const width = columnWidths
                .slice(cell.columnIndex, cell.columnIndex + cell.columnSpan)
                .reduce((sum, value) => sum + value, 0);
            const height = rowHeights
                .slice(cell.rowIndex, cell.rowIndex + cell.rowSpan)
                .reduce((sum, value) => sum + value, 0);
            doc.rect(x, y, width, height).stroke();
            doc.text(cell.text, x + 5, y + 5, {
                width: Math.max(20, width - 10),
                height: Math.max(12, height - 10),
                lineGap: 2,
                align: cell.align || "left",
            });
        }
        doc.restore();
        doc.y = startY + tableHeight + 10;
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
        const pages = await this.buildTranslationLayoutExportPages(options);
        const blocks: ExportBlock[] = [];
        for (const [pageIndex, page] of pages.entries()) {
            for (const item of page.headerItems) {
                if (item.type === "image") {
                    blocks.push({ type: "image", buffer: item.buffer, width: item.width, height: item.height });
                } else {
                    const lines = this.toExportLines(item.text);
                    if (lines.length > 0) blocks.push({ type: "text", lines, layoutBlock: item.block });
                }
            }
            if (page.bodyColumnCount === 2) blocks.push({ type: "column_start" });
            blocks.push(...page.body);
            if (page.bodyColumnCount === 2) blocks.push({ type: "column_end" });
            for (const item of page.footerItems) {
                if (item.type === "image") {
                    blocks.push({ type: "image", buffer: item.buffer, width: item.width, height: item.height });
                } else {
                    const lines = this.toExportLines(item.text);
                    if (lines.length > 0) blocks.push({ type: "text", lines, layoutBlock: item.block });
                }
            }
            if (pageIndex < pages.length - 1) blocks.push({ type: "page_break" });
        }
        return blocks;
    }

    private async buildTranslationLayoutExportPages(options: ExportOptions): Promise<TranslationLayoutExportPage[]> {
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
        const mediaKinds = new Set<TranslationLayoutBlock["kind"]>(["figure", "formula", "barcode"]);
        const pages: TranslationLayoutExportPage[] = [];

        const orderedPages = [...layout.pages].sort((left, right) => left.pageNumber - right.pageNumber);
        for (const page of orderedPages) {
            const orderedBlocks = [...page.blocks].sort((left, right) => left.readingOrder - right.readingOrder);
            const headerBand = resolveTranslationLayoutPageBand(page, "header");
            const footerBand = resolveTranslationLayoutPageBand(page, "footer");
            const bandForBlock = (block: TranslationLayoutBlock): "header" | "footer" | null => {
                if (block.kind === "header") return "header";
                if (block.kind === "footer") return "footer";
                if (!mediaKinds.has(block.kind)) return null;
                const visualBox = resolveTranslationLayoutVisualBox(block);
                const centerY = (visualBox[0] + visualBox[2]) / 2;
                if (centerY <= headerBand[2]) return "header";
                if (centerY >= footerBand[0]) return "footer";
                return null;
            };
            const bandByBlockId = new Map(
                orderedBlocks
                    .map(block => [block.id, bandForBlock(block)] as const)
                    .filter((entry): entry is readonly [string, "header" | "footer"] => entry[1] !== null),
            );
            const unorderedBodySourceBlocks = orderedBlocks.filter(block => !bandByBlockId.has(block.id));
            const bodyColumnPlan = resolveTranslationLayoutColumnPlan(unorderedBodySourceBlocks);
            const bodySourceBlocks = bodyColumnPlan.orderedBlocks;
            const translatedBlocks = bodySourceBlocks.filter(hasTargetForBlock);
            const primaryMediaIds = new Set(
                resolveTranslationLayoutPrimaryMediaBlocks(page).map(block => block.id),
            );
            const mediaBlocks = bodySourceBlocks.filter(block =>
                mediaKinds.has(block.kind) && primaryMediaIds.has(block.id)
            );
            const figureTextBlocks = translatedBlocks.filter(block => block.kind === "figure_text");
            const proseBlocks = translatedBlocks.filter(block =>
                block.kind !== "figure_text" && block.kind !== "table"
            );
            const useFullPageFigureFallback =
                mediaBlocks.length === 0
                && figureTextBlocks.length > 0
                && proseBlocks.length === 0
                && !bodySourceBlocks.some(block => block.kind === "table");

            const buildBandItems = async (band: "header" | "footer"): Promise<ExportBandItem[]> => {
                const result: ExportBandItem[] = [];
                for (const block of orderedBlocks.filter(candidate => bandByBlockId.get(candidate.id) === band)) {
                    if (mediaKinds.has(block.kind)) {
                        // Header/footer output must remain editable Word content. OCR can
                        // classify partial logos or page-band crops as figures; exporting
                        // those images recreates the screenshot behavior this path replaces.
                        continue;
                    }
                    const text = targetForBlock(block);
                    result.push({
                        type: "text",
                        block,
                        text: typeof text === "string" ? text : block.text,
                    });
                }
                return result;
            };
            const body: ExportBlock[] = [];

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
                if (pageImage) body.push(pageImage);
            }

            const tableGroups = new Map<string, TranslationLayoutBlock[]>();
            for (const block of bodySourceBlocks.filter(candidate => candidate.kind === "table")) {
                const tableId = block.tableCell?.tableId || block.id;
                const group = tableGroups.get(tableId) || [];
                group.push(block);
                tableGroups.set(tableId, group);
            }
            const emittedTableIds = new Set<string>();
            let emittedColumnBreak = false;
            for (const block of bodySourceBlocks) {
                if (
                    bodyColumnPlan.columnCount === 2
                    && !emittedColumnBreak
                    && bodyColumnPlan.columnIndexByBlockId[block.id] === 1
                ) {
                    body.push({ type: "column_break" });
                    emittedColumnBreak = true;
                }
                if (block.kind === "table") {
                    const tableId = block.tableCell?.tableId || block.id;
                    if (emittedTableIds.has(tableId)) continue;
                    emittedTableIds.add(tableId);
                    const table = this.buildExportTable(tableGroups.get(tableId) || [block], targetForBlock);
                    if (table) body.push(table);
                    continue;
                }
                if (mediaKinds.has(block.kind)) {
                    if (!primaryMediaIds.has(block.id)) continue;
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
                    if (image) body.push(image);
                    continue;
                }
                if (block.kind === "figure_text" && (mediaBlocks.length > 0 || useFullPageFigureFallback)) {
                    continue;
                }

                const target = targetForBlock(block);
                const text = typeof target === "string" ? target : block.translate ? "" : block.text;
                if (!text) continue;
                const lines = this.toExportLinesForLayoutBlock(text, block);
                if (lines.length > 0) body.push({ type: "text", lines, layoutBlock: block });
            }

            pages.push({
                pageNumber: page.pageNumber,
                headerItems: await buildBandItems("header"),
                footerItems: await buildBandItems("footer"),
                body,
                bodyColumnCount: bodyColumnPlan.columnCount,
            });
        }

        return pages;
    }

    private buildExportTable(
        blocks: readonly TranslationLayoutBlock[],
        targetForBlock: (block: TranslationLayoutBlock) => string | undefined,
    ): Extract<ExportBlock, { type: "table" }> | null {
        if (blocks.length === 0) return null;
        const cells = blocks.map((block, index): ExportTableCell => {
            const tableCell = block.tableCell;
            const target = targetForBlock(block);
            return {
                text: typeof target === "string" ? target : block.text,
                rowIndex: tableCell?.rowIndex ?? index,
                columnIndex: tableCell?.columnIndex ?? 0,
                rowSpan: tableCell?.rowSpan ?? 1,
                columnSpan: tableCell?.columnSpan ?? 1,
                align: block.style?.align,
                bold: block.style?.bold,
                italic: block.style?.italic,
                fontScale: block.style?.fontScale,
            };
        });
        const rowCount = Math.max(...cells.map(cell => cell.rowIndex + cell.rowSpan), 1);
        const columnCount = Math.max(...cells.map(cell => cell.columnIndex + cell.columnSpan), 1);
        const weights = Array.from({ length: columnCount }, () => 1);
        for (const block of blocks) {
            const tableCell = block.tableCell;
            if (!tableCell || (tableCell.columnSpan || 1) !== 1) continue;
            const width = Math.max(1, block.box2d[3] - block.box2d[1]);
            weights[tableCell.columnIndex] = Math.max(weights[tableCell.columnIndex] || 1, width);
        }
        const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
        const columnWidths = weights.map(weight => Math.max(360, Math.round((weight / totalWeight) * 9000)));
        return { type: "table", cells, rowCount, columnCount, columnWidths };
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

    private toExportLinesForLayoutBlock(
        content: string,
        block: TranslationLayoutBlock,
    ): ExportLine[] {
        const structuralLevel: 0 | 1 | 2 = block.kind === "title"
            ? 1
            : block.kind === "heading"
            ? 2
            : 0;
        return this.toExportLines(content).map(line => ({
            ...line,
            level: line.level || structuralLevel,
        }));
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
