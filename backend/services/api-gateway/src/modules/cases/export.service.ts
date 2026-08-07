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
import sharp = require("sharp");
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
    resolveTranslationLayoutColumnPlan,
    resolveTranslationLayoutMediaGroup,
    resolveTranslationLayoutPageBand,
    resolveTranslationLayoutPrimaryMediaBlocks,
    resolveTranslationLayoutVisualBox,
    type TranslationLayoutBox,
    type TranslationLayoutBlock,
    type TranslationLayoutPage,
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
    | { type: "image"; buffer: Buffer; width: number; height: number; sourceBox?: TranslationLayoutBox; docxScale?: number }
    | { type: "paired_columns"; left: ExportBlock[]; right: ExportBlock[] }
    | { type: "column_start" }
    | { type: "column_break" }
    | { type: "column_end" }
    | { type: "page_break" };

type ExportBandItem =
    | { type: "text"; block: TranslationLayoutBlock; text: string }
    | { type: "image"; block: TranslationLayoutBlock; buffer: Buffer; width: number; height: number };

type TranslationLayoutExportPage = {
    pageNumber: number;
    sourcePageGeometry: FixedPageGeometry | null;
    translatedPageImage: Extract<ExportBlock, { type: "image" }> | null;
    headerItems: ExportBandItem[];
    footerItems: ExportBandItem[];
    body: ExportBlock[];
    bodyColumnCount: 1 | 2;
};

type SourcePageDensity = "standard" | "dense" | "very_dense";

type FixedPageGeometry = {
    widthTwips: number;
    heightTwips: number;
    widthPoints: number;
    heightPoints: number;
};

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
const SOURCE_PAGE_RENDER_DPI = 144;
const TRANSLATION_LAYOUT_MEDIA_KINDS = new Set<TranslationLayoutBlock["kind"]>(["figure", "formula", "barcode"]);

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
            const translationPages = await this.buildTranslationLayoutExportPages(options, false);
            if (translationPages.length > 0) {
                const sections = translationPages.map((page, index) => {
                    const geometry = page.sourcePageGeometry;
                    const pageWidth = geometry?.widthTwips ?? A4_DOCX_SIZE.width;
                    const pageHeight = geometry?.heightTwips ?? A4_DOCX_SIZE.height;
                    const horizontalMargin = geometry
                        ? Math.max(480, Math.round(pageWidth * 0.055))
                        : 720;
                    const verticalMargin = geometry
                        ? Math.max(640, Math.round(pageHeight * 0.055))
                        : 900;
                    const availableWidthPoints = (pageWidth - horizontalMargin * 2) / 20;
                    const availableHeightPoints = (pageHeight - verticalMargin * 2) / 20;
                    const columnDivisor = page.bodyColumnCount === 2 ? 2.08 : 1;
                    return {
                        properties: {
                            type: index === 0 ? undefined : SectionType.NEXT_PAGE,
                            page: {
                                size: { width: pageWidth, height: pageHeight },
                                margin: {
                                    top: verticalMargin,
                                    right: horizontalMargin,
                                    bottom: verticalMargin,
                                    left: horizontalMargin,
                                    header: 240,
                                    footer: 240,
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
                            {
                                maxImageWidth: Math.max(1, Math.floor(
                                    (availableWidthPoints * (96 / 72)) / columnDivisor,
                                )),
                                maxImageHeight: Math.max(1, Math.floor(availableHeightPoints * (96 / 72))),
                            },
                        ),
                    };
                });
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
        imageBounds: { maxImageWidth: number; maxImageHeight: number } = {
            maxImageWidth: 550,
            maxImageHeight: 720,
        },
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
                const docxScale = block.docxScale ?? 1;
                const sourceWidthRatio = block.sourceBox
                    ? Math.max(0.05, (block.sourceBox[3] - block.sourceBox[1]) / 1000)
                    : 1;
                const sourceHeightRatio = block.sourceBox
                    ? Math.max(0.05, (block.sourceBox[2] - block.sourceBox[0]) / 1000)
                    : 1;
                const scale = Math.min(
                    1,
                    (imageBounds.maxImageWidth * sourceWidthRatio * docxScale) / Math.max(1, block.width),
                    (imageBounds.maxImageHeight * sourceHeightRatio * docxScale) / Math.max(1, block.height),
                );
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
            if (block.type === "paired_columns") {
                const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
                const borders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
                const cellChildren = (column: readonly ExportBlock[]) => {
                    const built = this.buildDocxChildren(column, config, sourcePageDensity, {
                        maxImageWidth: Math.max(1, Math.floor(imageBounds.maxImageWidth / 2)),
                        maxImageHeight: imageBounds.maxImageHeight,
                    });
                    return built.length > 0 ? built : [new Paragraph({ children: [] })];
                };
                children.push(new Table({
                    width: { size: 100, type: WidthType.PERCENTAGE },
                    layout: TableLayoutType.FIXED,
                    borders,
                    rows: [new TableRow({
                        cantSplit: true,
                        children: [
                            new TableCell({
                                width: { size: 50, type: WidthType.PERCENTAGE },
                                borders,
                                margins: { top: 0, bottom: 0, left: 0, right: 100 },
                                children: cellChildren(block.left),
                            }),
                            new TableCell({
                                width: { size: 50, type: WidthType.PERCENTAGE },
                                borders,
                                margins: { top: 0, bottom: 0, left: 100, right: 0 },
                                children: cellChildren(block.right),
                            }),
                        ],
                    })],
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

    private resolveFixedPageGeometry(
        backgroundImage: Extract<ExportBlock, { type: "image" }>,
    ): FixedPageGeometry {
        const sourceWidth = Math.max(1, backgroundImage.width);
        const sourceHeight = Math.max(1, backgroundImage.height);
        const widthPoints = (sourceWidth / SOURCE_PAGE_RENDER_DPI) * 72;
        const heightPoints = (sourceHeight / SOURCE_PAGE_RENDER_DPI) * 72;
        const widthTwips = Math.round(widthPoints * 20);
        const heightTwips = Math.round(heightPoints * 20);
        return {
            widthTwips,
            heightTwips,
            widthPoints,
            heightPoints,
        };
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

            const translationPages = await this.buildTranslationLayoutExportPages(options, true);
            if (
                translationPages.length > 0
                && translationPages.every(page => page.translatedPageImage !== null)
            ) {
                return this.exportFixedLayoutPdfWithPdfKit(caseId, translationPages);
            }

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
        const translationPages = await this.buildTranslationLayoutExportPages(options);
        if (
            translationPages.length > 0
            && translationPages.every(page => page.translatedPageImage !== null)
        ) {
            return this.exportFixedLayoutPdfWithPdfKit(caseId, translationPages);
        }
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
                } else if (block.type === "paired_columns") {
                    for (const column of [block.left, block.right]) {
                        for (const child of column) {
                            if (child.type !== "text") continue;
                            for (const line of child.lines) {
                                if (!line.text.trim()) continue;
                                doc.fontSize(8.5).text(line.text, {
                                    lineGap: 2,
                                    paragraphGap: 2.5,
                                    align: child.layoutBlock?.style?.align,
                                });
                            }
                        }
                    }
                } else if (block.type === "text") {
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

    private async exportFixedLayoutPdfWithPdfKit(
        caseId: string,
        pages: readonly TranslationLayoutExportPage[],
    ): Promise<Buffer> {
        return new Promise<Buffer>((resolve, reject) => {
            const doc = new PDFDocument({
                autoFirstPage: false,
                margin: 0,
                info: { Title: `FlowMind Export ${caseId}`, Producer: "FlowMind" },
            });
            const chunks: Buffer[] = [];
            doc.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
            doc.on("error", reject);
            doc.on("end", () => resolve(Buffer.concat(chunks)));
            try {
                for (const page of pages) {
                    const image = page.translatedPageImage!;
                    const geometry = this.resolveFixedPageGeometry(image);
                    doc.addPage({
                        size: [geometry.widthPoints, geometry.heightPoints],
                        margin: 0,
                    });
                    doc.image(image.buffer, 0, 0, {
                        width: geometry.widthPoints,
                        height: geometry.heightPoints,
                    });
                }
                doc.end();
            } catch (error) {
                reject(error);
            }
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
        const pages = await this.buildTranslationLayoutExportPages(options, false);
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

    private async buildTranslationLayoutExportPages(
        options: ExportOptions,
        composeTranslatedPageImages = true,
    ): Promise<TranslationLayoutExportPage[]> {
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
        const mediaKinds = TRANSLATION_LAYOUT_MEDIA_KINDS;
        const pages: TranslationLayoutExportPage[] = [];

        const orderedPages = [...layout.pages].sort((left, right) => left.pageNumber - right.pageNumber);
        for (const page of orderedPages) {
            const pageRenderer = (this.documentsService as DocumentsService & {
                renderDocumentPageImage?: (documentId: string, pageNumber: number) => Promise<string>;
            }).renderDocumentPageImage;
            const backgroundImage = typeof pageRenderer === "function"
                ? await this.readExportImage(
                    () => pageRenderer.call(this.documentsService, docId, page.pageNumber),
                    `source page ${page.pageNumber}`,
                )
                : null;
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

            const singleMediaGroup = mediaBlocks.length === 1
                ? resolveTranslationLayoutMediaGroup(page, mediaBlocks[0]!.id)
                : null;
            const upperSplitBlocks = singleMediaGroup && singleMediaGroup.cropBox2d[0] >= 320
                ? bodySourceBlocks.filter(block => {
                    if (mediaKinds.has(block.kind) || block.kind === "figure_text" || block.kind === "table") return false;
                    const box = resolveTranslationLayoutVisualBox(block);
                    return box[2] <= singleMediaGroup.cropBox2d[0] + 8;
                })
                : [];
            const upperLeftBlocks = upperSplitBlocks.filter(block => {
                const box = resolveTranslationLayoutVisualBox(block);
                return (box[1] + box[3]) / 2 < 500;
            });
            const upperRightBlocks = upperSplitBlocks.filter(block => !upperLeftBlocks.includes(block));
            const useEditableUpperColumns = upperSplitBlocks.length >= 8
                && upperLeftBlocks.length >= 2
                && upperRightBlocks.length >= 2;
            const upperSplitIds = new Set(useEditableUpperColumns ? upperSplitBlocks.map(block => block.id) : []);
            const buildTextBlock = (block: TranslationLayoutBlock): ExportBlock | null => {
                const target = targetForBlock(block);
                const text = typeof target === "string" ? target : block.translate ? "" : block.text;
                if (!text) return null;
                const lines = this.toExportLinesForLayoutBlock(text, block);
                return lines.length > 0 ? { type: "text", lines, layoutBlock: block } : null;
            };

            if (useEditableUpperColumns) {
                body.push({
                    type: "paired_columns",
                    left: upperLeftBlocks.map(buildTextBlock).filter((block): block is ExportBlock => block !== null),
                    right: upperRightBlocks.map(buildTextBlock).filter((block): block is ExportBlock => block !== null),
                });
            }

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
                if (pageImage) body.push({ ...pageImage, sourceBox: [0, 0, 1000, 1000] });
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
                if (upperSplitIds.has(block.id)) continue;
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
                    const tableBlocks = tableGroups.get(tableId) || [block];
                    const table = this.buildExportTable(tableBlocks, targetForBlock);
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
                    const mediaGroup = resolveTranslationLayoutMediaGroup(page, block.id);
                    if (image) body.push({
                        ...image,
                        ...(mediaGroup ? { sourceBox: mediaGroup.cropBox2d } : {}),
                        ...(useEditableUpperColumns ? { docxScale: 0.72 } : {}),
                    });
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

            let translatedPageImage: Extract<ExportBlock, { type: "image" }> | null = null;
            if (backgroundImage && composeTranslatedPageImages) {
                try {
                    translatedPageImage = await this.renderTranslatedLayoutExportPageImage(
                        backgroundImage,
                        page,
                        targetForBlock,
                    );
                } catch (error) {
                    console.warn(`[ExportService] Failed to compose translated page ${page.pageNumber}:`, error);
                }
            }

            pages.push({
                pageNumber: page.pageNumber,
                sourcePageGeometry: backgroundImage
                    ? this.resolveFixedPageGeometry(backgroundImage)
                    : null,
                translatedPageImage,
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

    private async renderTranslatedLayoutExportPageImage(
        backgroundImage: Extract<ExportBlock, { type: "image" }>,
        page: TranslationLayoutPage,
        targetForBlock: (block: TranslationLayoutBlock) => string | undefined,
    ): Promise<Extract<ExportBlock, { type: "image" }>> {
        const translatedBlocks = page.blocks.flatMap(block => {
            const target = targetForBlock(block);
            return typeof target === "string" && target.trim() ? [{ block, target }] : [];
        });
        if (translatedBlocks.length === 0) return backgroundImage;

        const proseBlocks = translatedBlocks.filter(({ block }) =>
            block.kind === "paragraph" || block.kind === "list" || block.kind === "other"
        );
        const mergedColumnBlocks = proseBlocks.filter(({ block }) => {
            const box = resolveTranslationLayoutVisualBox(block);
            return box[1] >= 220 && box[1] <= 300 && box[3] >= 700 && box[3] <= 780;
        });
        const singleMergedColumn = proseBlocks.length === 1
            && mergedColumnBlocks.length === 1
            && proseBlocks[0]!.block.text.length >= 140
            && resolveTranslationLayoutVisualBox(proseBlocks[0]!.block)[2]
                - resolveTranslationLayoutVisualBox(proseBlocks[0]!.block)[0] >= 50;
        const restoreMergedTwoColumns = (
            (proseBlocks.length >= 2 && mergedColumnBlocks.length / proseBlocks.length >= 0.7)
            || singleMergedColumn
        ) && !page.blocks.some(block => block.kind === "table");
        const mergedColumnIds = new Set(mergedColumnBlocks.map(({ block }) => block.id));
        const firstMergedTop = mergedColumnBlocks.length > 0
            ? Math.min(...mergedColumnBlocks.map(({ block }) => resolveTranslationLayoutVisualBox(block)[0]))
            : 1000;
        const mergedCoverBlocks = [
            ...mergedColumnBlocks,
            ...translatedBlocks.filter(({ block }) => {
                if (block.kind !== "heading" && block.kind !== "title") return false;
                const box = resolveTranslationLayoutVisualBox(block);
                return box[2] <= firstMergedTop && firstMergedTop - box[2] <= 32;
            }),
        ];
        const renderBlocks = translatedBlocks.flatMap(({ block, target }) => {
            if (!restoreMergedTwoColumns || !mergedColumnIds.has(block.id)) return [{ block, target }];
            const [leftTarget, rightTarget] = this.splitTranslatedExportText(target);
            const visualBox = resolveTranslationLayoutVisualBox(block);
            return [
                {
                    block: {
                        ...block,
                        id: `${block.id}-export-left-column`,
                        text: leftTarget,
                        box2d: [visualBox[0], 48, visualBox[2], 485] as TranslationLayoutBox,
                        rotation: 0 as const,
                    },
                    target: leftTarget,
                },
                {
                    block: {
                        ...block,
                        id: `${block.id}-export-right-column`,
                        text: rightTarget,
                        box2d: [visualBox[0], 515, visualBox[2], 952] as TranslationLayoutBox,
                        rotation: 0 as const,
                    },
                    target: rightTarget,
                },
            ];
        });

        const overlays = renderBlocks.map(({ block, target }, index) => {
            const box = resolveTranslationLayoutVisualBox(block);
            const left = (box[1] / 1000) * backgroundImage.width;
            const rawTop = (box[0] / 1000) * backgroundImage.height;
            const rawBottom = (box[2] / 1000) * backgroundImage.height;
            const width = Math.max(2, ((box[3] - box[1]) / 1000) * backgroundImage.width);
            const rawHeight = Math.max(2, rawBottom - rawTop);
            const explicitLineCount = Math.max(
                block.text.split("\n").length,
                target.split("\n").length,
            );
            const minimumHeight = explicitLineCount * this.preferredTranslatedExportFontSize(block) * 1.08;
            const top = Math.max(0, rawTop - Math.max(0, minimumHeight - rawHeight));
            const height = Math.max(rawHeight, rawBottom - top);
            const rotated = block.rotation === 90 || block.rotation === 270;
            const drawWidth = rotated ? height : width;
            const drawHeight = rotated ? width : height;
            const fitted = this.fitTranslatedExportText(target, block, drawWidth, drawHeight);
            const paddingX = block.kind === "table" ? 1 : Math.max(4, Math.min(12, height * 0.25));
            const paddingTop = 1;
            const paddingBottom = box[0] >= 170 ? Math.max(2, Math.min(8, height * 0.2)) : 1;
            const coverLeft = Math.max(0, left - paddingX);
            const coverTop = Math.max(0, top - paddingTop);
            const coverWidth = Math.min(backgroundImage.width - coverLeft, width + paddingX * 2);
            const coverHeight = Math.min(
                backgroundImage.height - coverTop,
                height + paddingTop + paddingBottom,
            );
            const centerX = left + width / 2;
            const centerY = top + height / 2;
            const align = block.style?.align || "left";
            const textX = align === "center"
                ? centerX
                : align === "right"
                ? left + width - 1
                : left + 1;
            const textAnchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
            const totalTextHeight = fitted.lines.length * fitted.lineHeight;
            const textTop = block.kind === "title" || block.kind === "heading" || block.kind === "header" || block.kind === "footer"
                ? top + Math.max(0, (height - totalTextHeight) / 2)
                : top;
            const rotation = block.rotation
                ? ` transform="rotate(${block.rotation} ${centerX.toFixed(2)} ${centerY.toFixed(2)})"`
                : "";
            const clipId = `translation-block-${page.pageNumber}-${index}`;
            const tspans = fitted.lines.map((line, lineIndex) =>
                `<tspan x="${textX.toFixed(2)}" y="${(textTop + lineIndex * fitted.lineHeight).toFixed(2)}">${this.escapeSvgText(line)}</tspan>`
            ).join("");
            const weight = block.style?.bold || block.kind === "title" ? 700 : 400;
            const italic = block.style?.italic ? " font-style=\"italic\"" : "";
            return {
                definition: `<clipPath id="${clipId}"><rect x="${left.toFixed(2)}" y="${top.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}"/></clipPath>`,
                cover: `<rect x="${coverLeft.toFixed(2)}" y="${coverTop.toFixed(2)}" width="${coverWidth.toFixed(2)}" height="${coverHeight.toFixed(2)}" fill="#ffffff"/>`,
                text: `<text${rotation} clip-path="url(#${clipId})" fill="#111111" `
                    + `font-family="Noto Serif CJK SC, Noto Sans CJK SC, Microsoft YaHei, serif" `
                    + `font-size="${fitted.fontSize.toFixed(2)}" font-weight="${weight}"${italic} `
                    + `text-anchor="${textAnchor}" dominant-baseline="hanging">${tspans}</text>`,
            };
        });
        const mergedColumnCover = restoreMergedTwoColumns
            ? (() => {
                const boxes = mergedCoverBlocks.map(({ block }) => resolveTranslationLayoutVisualBox(block));
                const top = Math.max(0, ((Math.min(...boxes.map(box => box[0])) - 8) / 1000) * backgroundImage.height);
                const bottom = Math.min(backgroundImage.height, ((Math.max(...boxes.map(box => box[2])) + 8) / 1000) * backgroundImage.height);
                const left = 0.035 * backgroundImage.width;
                const width = 0.93 * backgroundImage.width;
                return `<rect x="${left.toFixed(2)}" y="${top.toFixed(2)}" width="${width.toFixed(2)}" height="${Math.max(1, bottom - top).toFixed(2)}" fill="#ffffff"/>`;
            })()
            : "";
        const fullWidthProseCover = (
            proseBlocks.length >= 2
            && !page.blocks.some(block => block.kind === "table" || TRANSLATION_LAYOUT_MEDIA_KINDS.has(block.kind))
            && proseBlocks.every(({ block }) => {
                const box = resolveTranslationLayoutVisualBox(block);
                return box[3] - box[1] >= 600;
            })
        )
            ? (() => {
                const boxes = proseBlocks.map(({ block }) => resolveTranslationLayoutVisualBox(block));
                const top = Math.max(0, ((Math.min(...boxes.map(box => box[0])) - 8) / 1000) * backgroundImage.height);
                const bottom = Math.min(backgroundImage.height, ((Math.max(...boxes.map(box => box[2])) + 20) / 1000) * backgroundImage.height);
                const left = Math.max(0, ((Math.min(...boxes.map(box => box[1])) - 8) / 1000) * backgroundImage.width);
                const right = Math.min(backgroundImage.width, ((Math.max(...boxes.map(box => box[3])) + 8) / 1000) * backgroundImage.width);
                return `<rect x="${left.toFixed(2)}" y="${top.toFixed(2)}" width="${Math.max(1, right - left).toFixed(2)}" height="${Math.max(1, bottom - top).toFixed(2)}" fill="#ffffff"/>`;
            })()
            : "";
        const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${backgroundImage.width}" height="${backgroundImage.height}" viewBox="0 0 ${backgroundImage.width} ${backgroundImage.height}">`
            + `<defs>${overlays.map(overlay => overlay.definition).join("")}</defs>`
            + mergedColumnCover
            + fullWidthProseCover
            + overlays.map(overlay => overlay.cover).join("")
            + overlays.map(overlay => overlay.text).join("")
            + `</svg>`;
        const buffer = await sharp(backgroundImage.buffer)
            .composite([{ input: Buffer.from(overlaySvg), left: 0, top: 0 }])
            .png()
            .toBuffer();
        return {
            type: "image",
            buffer,
            width: backgroundImage.width,
            height: backgroundImage.height,
        };
    }

    private splitTranslatedExportText(text: string): [string, string] {
        const flattened = text.split("\n").join(" ").trim();
        const characters = Array.from(flattened);
        const totalWeight = characters.reduce(
            (sum, character) => sum + this.translatedExportCharacterWeight(character),
            0,
        );
        const targetWeight = totalWeight / 2;
        let weight = 0;
        let splitIndex = Math.max(1, Math.floor(characters.length / 2));
        for (let index = 0; index < characters.length; index += 1) {
            weight += this.translatedExportCharacterWeight(characters[index]!);
            if (weight >= targetWeight) {
                splitIndex = Math.max(1, index + 1);
                break;
            }
        }
        return [
            characters.slice(0, splitIndex).join("").trim(),
            characters.slice(splitIndex).join("").trim(),
        ];
    }

    private fitTranslatedExportText(
        text: string,
        block: TranslationLayoutBlock,
        width: number,
        height: number,
    ): { lines: string[]; fontSize: number; lineHeight: number } {
        const preferred = this.preferredTranslatedExportFontSize(block);
        const maximum = Math.max(7, Math.min(preferred, height * 0.84));
        let fallbackLines = [text];
        for (let fontSize = maximum; fontSize >= 7; fontSize -= 0.5) {
            const lines = text
                .split("\n")
                .flatMap(part => this.wrapTranslatedExportLine(part, Math.max(1, width / fontSize)));
            fallbackLines = lines;
            const lineHeight = fontSize * 1.08;
            if (lines.length * lineHeight <= height + 0.5) {
                return { lines, fontSize, lineHeight };
            }
        }
        return { lines: fallbackLines, fontSize: 7, lineHeight: 7.56 };
    }

    private preferredTranslatedExportFontSize(block: TranslationLayoutBlock): number {
        const scale = block.style?.fontScale;
        return scale === "xs"
            ? 15
            : scale === "sm"
            ? 17
            : scale === "md"
            ? 19
            : scale === "lg"
            ? 22
            : scale === "xl"
            ? 26
            : block.kind === "title"
            ? 24
            : block.kind === "heading"
            ? 18
            : block.kind === "footer" || block.kind === "header"
            ? 14
            : 16;
    }

    private wrapTranslatedExportLine(text: string, capacity: number): string[] {
        const characters = Array.from(text || " ");
        const lines: string[] = [];
        let current = "";
        let weight = 0;
        for (const character of characters) {
            const characterWeight = this.translatedExportCharacterWeight(character);
            if (current && weight + characterWeight > capacity) {
                lines.push(current.trimEnd());
                current = character.trim().length ? character : "";
                weight = current ? characterWeight : 0;
                continue;
            }
            current += character;
            weight += characterWeight;
        }
        if (current || lines.length === 0) lines.push(current.trimEnd());
        return lines;
    }

    private translatedExportCharacterWeight(character: string): number {
        if (!character.trim()) return 0.3;
        const codePoint = character.codePointAt(0) || 0;
        if (codePoint > 0x2ff) return 1;
        if (character === character.toUpperCase() && character !== character.toLowerCase()) return 0.65;
        return 0.55;
    }

    private escapeSvgText(value: string): string {
        return value
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&apos;");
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
