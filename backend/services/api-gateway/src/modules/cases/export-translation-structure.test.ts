import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import test = require("node:test");
import PizZip = require("pizzip");
import sharp = require("sharp");
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import { ExportService } from "./export.service";

test("DOCX export keeps translated tables and live header/footer text as Word structures", async () => {
    const layout: TranslationLayoutDocument = {
        version: 1,
        docId: "doc-structure",
        filename: "oa.pdf",
        source: "gemini_layout",
        pages: [{
            pageNumber: 1,
            width: 1000,
            height: 1000,
            blocks: [
                {
                    id: "header-office",
                    kind: "header",
                    text: "国家知识产权局",
                    box2d: [25, 260, 80, 740],
                    rotation: 0,
                    readingOrder: 0,
                    translate: true,
                    segmentId: "seg_header",
                    style: { bold: true, align: "center" },
                },
                {
                    id: "table-number",
                    kind: "table",
                    text: "编号",
                    box2d: [260, 70, 330, 170],
                    rotation: 0,
                    readingOrder: 1,
                    translate: true,
                    segmentId: "seg_number",
                    tableCell: { tableId: "prior-art", rowIndex: 0, columnIndex: 0, rowSpan: 1, columnSpan: 1 },
                    style: { align: "center" },
                },
                {
                    id: "table-name",
                    kind: "table",
                    text: "文件名称",
                    box2d: [260, 170, 330, 760],
                    rotation: 0,
                    readingOrder: 2,
                    translate: true,
                    segmentId: "seg_name",
                    tableCell: { tableId: "prior-art", rowIndex: 0, columnIndex: 1, rowSpan: 1, columnSpan: 1 },
                    style: { align: "center" },
                },
                {
                    id: "table-value",
                    kind: "table",
                    text: "CN 105841687A",
                    box2d: [330, 170, 400, 760],
                    rotation: 0,
                    readingOrder: 3,
                    translate: false,
                    tableCell: { tableId: "prior-art", rowIndex: 1, columnIndex: 1, rowSpan: 1, columnSpan: 1 },
                    style: { align: "center" },
                },
                {
                    id: "footer-note",
                    kind: "footer",
                    text: "纸件申请，回函请寄",
                    box2d: [920, 170, 970, 880],
                    rotation: 0,
                    readingOrder: 4,
                    translate: true,
                    segmentId: "seg_footer",
                    style: { fontScale: "xs" },
                },
                {
                    id: "body-heading",
                    kind: "heading",
                    text: "发明内容",
                    box2d: [430, 80, 500, 920],
                    rotation: 0,
                    readingOrder: 5,
                    translate: true,
                    segmentId: "seg_heading",
                    style: { fontScale: "xl", bold: true },
                },
                {
                    id: "header-logo-crop",
                    kind: "figure",
                    text: "",
                    box2d: [10, 20, 90, 180],
                    rotation: 0,
                    readingOrder: 6,
                    translate: false,
                },
            ],
        }],
    };
    const documentsService = {
        getDocumentTranslationLayout: async () => layout,
    };
    const service = new ExportService(documentsService as any);
    const buffer = await service.exportDocx("case-1", "", {
        translationLayoutDocId: "doc-structure",
        translationTargets: {
            seg_header: "China National Intellectual Property Administration",
            seg_number: "No.",
            seg_name: "Document name",
            seg_footer: "For paper applications, send correspondence to:",
            seg_heading: "Summary of the Invention",
        },
    });

    const zip = new PizZip(buffer);
    const documentXml = zip.file("word/document.xml")?.asText() || "";
    const headerXml = zip.file("word/header1.xml")?.asText() || "";
    const footerXml = zip.file("word/footer1.xml")?.asText() || "";

    assert.match(documentXml, /<w:tbl>/);
    assert.match(documentXml, /Document name/);
    assert.match(documentXml, /CN 105841687A/);
    assert.match(headerXml, /China National Intellectual Property Administration/);
    assert.match(footerXml, /For paper applications, send correspondence to:/);
    assert.match(headerXml, /<w:gridCol w:w="9000"\/>/);
    assert.match(footerXml, /<w:gridCol w:w="9000"\/>/);
    assert.match(documentXml, /<w:sz w:val="18"\/>/);
    assert.match(documentXml, /<w:sz w:val="24"\/>/);
    assert.match(documentXml, /Times New Roman/);
    assert.match(headerXml, /Times New Roman/);
    assert.match(footerXml, /Times New Roman/);
    assert.doesNotMatch(headerXml, /<w:drawing>/);
    assert.doesNotMatch(footerXml, /<w:drawing>/);
});

test("DOCX export restores two patent columns and geometric heading order", async () => {
    const layout: TranslationLayoutDocument = {
        version: 1,
        docId: "doc-two-column",
        source: "gemini_layout",
        pages: [{
            pageNumber: 15,
            width: 1000,
            height: 1000,
            blocks: [
                { id: "right-1", kind: "paragraph", text: "[0010] Right one.", box2d: [80, 530, 150, 920], rotation: 0, readingOrder: 0, translate: true, segmentId: "seg_right_1" },
                { id: "right-2", kind: "paragraph", text: "[0011] Right two.", box2d: [180, 530, 250, 920], rotation: 0, readingOrder: 1, translate: true, segmentId: "seg_right_2" },
                { id: "right-3", kind: "paragraph", text: "[0012] Right three.", box2d: [280, 530, 350, 920], rotation: 0, readingOrder: 2, translate: true, segmentId: "seg_right_3" },
                { id: "left-1", kind: "paragraph", text: "[0001] Left one.", box2d: [250, 80, 320, 470], rotation: 0, readingOrder: 3, translate: true, segmentId: "seg_left_1" },
                { id: "left-2", kind: "paragraph", text: "[0002] Left two.", box2d: [350, 80, 420, 470], rotation: 0, readingOrder: 4, translate: true, segmentId: "seg_left_2" },
                { id: "summary", kind: "heading", text: "SUMMARY OF THE INVENTION", box2d: [480, 120, 535, 430], rotation: 0, readingOrder: 16, translate: true, segmentId: "seg_summary" },
                { id: "title", kind: "title", text: "INFORMATION PROCESSING APPARATUS", box2d: [35, 95, 110, 455], rotation: 0, readingOrder: 17, translate: true, segmentId: "seg_title", style: { bold: true, fontScale: "xl", align: "center" } },
                { id: "background", kind: "heading", text: "BACKGROUND OF THE INVENTION", box2d: [145, 125, 200, 425], rotation: 0, readingOrder: 18, translate: true, segmentId: "seg_background", style: { bold: true, align: "center" } },
            ],
        }],
    };
    const documentsService = { getDocumentTranslationLayout: async () => layout };
    const service = new ExportService(documentsService as any);
    const buffer = await service.exportDocx("case-two-column", "", {
        translationLayoutDocId: layout.docId,
        translationTargets: {
            seg_title: "信息处理设备",
            seg_background: "背景技术",
            seg_left_1: "[0001] 左栏第一段。",
            seg_left_2: "[0002] 左栏第二段。",
            seg_summary: "发明内容",
            seg_right_1: "[0010] 右栏第一段。",
            seg_right_2: "[0011] 右栏第二段。",
            seg_right_3: "[0012] 右栏第三段。",
        },
    });
    const documentXml = new PizZip(buffer).file("word/document.xml")?.asText() || "";

    assert.match(documentXml, /<w:cols[^>]*w:num="2"/);
    assert.match(documentXml, /<w:br w:type="column"\/>/);
    assert.ok(documentXml.indexOf("信息处理设备") < documentXml.indexOf("背景技术"));
    assert.ok(documentXml.indexOf("背景技术") < documentXml.indexOf("[0001] 左栏第一段。"));
    assert.ok(documentXml.indexOf("发明内容") < documentXml.indexOf("[0010] 右栏第一段。"));
    assert.match(documentXml, /信息处理设备/);
    assert.match(documentXml, /<w:b\/>/);
});

test("DOCX export emits an enclosing diagram once when OCR also returns tiny figure fragments", async () => {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "flowmind-export-test-"));
    const imagePath = path.join(tempDir, "figure.png");
    await fs.promises.writeFile(
        imagePath,
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
    );
    try {
        const layout: TranslationLayoutDocument = {
            version: 1,
            docId: "doc-figure-fragments",
            source: "gemini_layout",
            pages: [{
                pageNumber: 19,
                width: 1000,
                height: 1000,
                blocks: [
                    {
                        id: "full-figure",
                        kind: "figure",
                        text: "",
                        box2d: [130, 180, 774, 926],
                        rotation: 0,
                        readingOrder: 0,
                        translate: false,
                    },
                    {
                        id: "tiny-fragment",
                        kind: "figure",
                        text: "",
                        box2d: [136, 306, 148, 332],
                        rotation: 0,
                        readingOrder: 1,
                        translate: false,
                    },
                    {
                        id: "second-diagram-on-the-same-drawings-page",
                        kind: "figure",
                        text: "",
                        box2d: [200, 200, 400, 500],
                        rotation: 0,
                        readingOrder: 2,
                        translate: false,
                    },
                    {
                        id: "figure-label",
                        kind: "figure_text",
                        text: "防火墙",
                        box2d: [654, 313, 666, 360],
                        rotation: 270,
                        readingOrder: 3,
                        translate: true,
                        segmentId: "seg_firewall",
                    },
                ],
            }],
        };
        const renderedBlockIds: string[] = [];
        const documentsService = {
            getDocumentTranslationLayout: async () => layout,
            renderTranslatedDocumentLayoutBlockImage: async (
                _docId: string,
                _pageNumber: number,
                blockId: string,
            ) => {
                renderedBlockIds.push(blockId);
                return imagePath;
            },
        };
        const service = new ExportService(documentsService as any);
        const buffer = await service.exportDocx("case-figure", "", {
            translationLayoutDocId: layout.docId,
            translationTargets: { seg_firewall: "Firewall" },
        });
        const documentXml = new PizZip(buffer).file("word/document.xml")?.asText() || "";

        assert.deepEqual(renderedBlockIds, ["full-figure"]);
        assert.equal((documentXml.match(/<w:drawing>/g) || []).length, 1);
    } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
});

test("DOCX export compacts a split-layout cover above its source-sized editable figure", async () => {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "flowmind-cover-export-"));
    const pageImagePath = path.join(tempDir, "page.png");
    const figureImagePath = path.join(tempDir, "figure.png");
    await fs.promises.writeFile(pageImagePath, await sharp({
        create: { width: 600, height: 848, channels: 3, background: "white" },
    }).png().toBuffer());
    await fs.promises.writeFile(figureImagePath, await sharp({
        create: { width: 600, height: 420, channels: 3, background: "white" },
    }).png().toBuffer());
    try {
        const textBlocks = Array.from({ length: 8 }, (_, index) => ({
            id: `cover-text-${index}`,
            kind: "paragraph" as const,
            text: `Source cover text ${index}`,
            box2d: [70 + index * 35, index % 2 === 0 ? 100 : 560, 95 + index * 35, index % 2 === 0 ? 440 : 900] as [number, number, number, number],
            rotation: 0 as const,
            readingOrder: index,
            translate: true,
            segmentId: `cover-segment-${index}`,
        }));
        const layout: TranslationLayoutDocument = {
            version: 1,
            docId: "doc-editable-cover",
            source: "gemini_layout",
            pages: [{
                pageNumber: 1,
                width: 1000,
                height: 1000,
                blocks: [
                    ...textBlocks,
                    {
                        id: "cover-figure",
                        kind: "figure",
                        text: "",
                        box2d: [500, 160, 900, 840],
                        rotation: 0,
                        readingOrder: 20,
                        translate: false,
                    },
                ],
            }],
        };
        const documentsService = {
            getDocumentTranslationLayout: async () => layout,
            renderDocumentPageImage: async () => pageImagePath,
            renderTranslatedDocumentLayoutBlockImage: async () => figureImagePath,
        };
        const service = new ExportService(documentsService as any);
        const buffer = await service.exportDocx("case-cover", "", {
            translationLayoutDocId: layout.docId,
            translationTargets: Object.fromEntries(textBlocks.map((block, index) => [block.segmentId, `Editable target ${index}`])),
        });
        const documentXml = new PizZip(buffer).file("word/document.xml")?.asText() || "";

        assert.match(documentXml, /<w:tbl>/);
        assert.equal((documentXml.match(/<w:tc>/g) || []).length, 2);
        assert.equal((documentXml.match(/<w:drawing>/g) || []).length, 1);
        assert.match(documentXml, /Editable target 0/);
        assert.match(documentXml, /Editable target 7/);
        assert.doesNotMatch(documentXml, /Source cover text/);
    } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
});

test("layout-preserving DOCX export keeps source page geometry with editable Word text", async () => {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "flowmind-fixed-page-export-"));
    const pageImagePath = path.join(tempDir, "page.png");
    const sourceImage = await sharp({
        create: { width: 600, height: 848, channels: 3, background: "#ffffff" },
    }).composite([{
        input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="848"><text x="70" y="155" font-size="24">SOURCE TEXT</text><rect x="297" y="120" width="6" height="200" fill="#111"/><rect x="160" y="300" width="280" height="180" fill="none" stroke="#111" stroke-width="4"/></svg>'),
    }]).png().toBuffer();
    await fs.promises.writeFile(pageImagePath, sourceImage);
    try {
        const layout: TranslationLayoutDocument = {
            version: 1,
            docId: "doc-fixed-page",
            source: "gemini_layout",
            pages: [{
                pageNumber: 1,
                width: 1000,
                height: 1000,
                blocks: [
                    {
                        id: "translated-paragraph-1",
                        kind: "paragraph",
                        text: "SOURCE TEXT IN TWO PHYSICAL COLUMNS WITH ENOUGH CONTENT TO IDENTIFY THE MERGED COLUMN LANE",
                        box2d: [150, 250, 210, 750],
                        rotation: 0,
                        readingOrder: 0,
                        translate: true,
                        segmentId: "seg_translated_1",
                        style: { fontScale: "md" },
                    },
                    {
                        id: "translated-paragraph-2",
                        kind: "paragraph",
                        text: "SECOND SOURCE PARAGRAPH IN THE SAME MERGED COLUMN LANE",
                        box2d: [240, 250, 300, 750],
                        rotation: 0,
                        readingOrder: 1,
                        translate: true,
                        segmentId: "seg_translated_2",
                        style: { fontScale: "md" },
                    },
                ],
            }],
        };
        const documentsService = {
            getDocumentTranslationLayout: async () => layout,
            renderDocumentPageImage: async () => pageImagePath,
        };
        const service = new ExportService(documentsService as any);
        const buffer = await service.exportDocx("case-fixed-page", "", {
            translationLayoutDocId: layout.docId,
            translationTargets: {
                seg_translated_1: "第一页译文保持原位，并恢复左右两栏。",
                seg_translated_2: "第二段译文也保持原页结构。",
            },
        });
        const zip = new PizZip(buffer);
        const documentXml = zip.file("word/document.xml")?.asText() || "";
        const headerXml = zip.file("word/header1.xml")?.asText() || "";
        assert.equal(documentXml.split("<w:sectPr").length - 1, 1);
        assert.ok(documentXml.includes('<w:pgSz w:w="6000" w:h="8480"'));
        assert.ok(documentXml.includes("<w:t"));
        assert.ok(!documentXml.includes("SOURCE TEXT IN TWO PHYSICAL COLUMNS"));
        assert.equal(Object.keys(zip.files).filter(name => name.startsWith("word/media/")).length, 0);
        assert.doesNotMatch(headerXml, /<w:drawing>/);
        assert.ok(!documentXml.includes("<w:tbl>"));

        let libreOfficeCalled = false;
        const officePdf = Buffer.from("%PDF-office-export");
        (service as any).tryExportPdfViaLibreOffice = async () => {
            libreOfficeCalled = true;
            return officePdf;
        };
        const pdf = await service.exportPdf("case-fixed-page", "", {
            translationLayoutDocId: layout.docId,
            translationTargets: {
                seg_translated_1: "Editable translated first paragraph",
                seg_translated_2: "Editable translated second paragraph",
            },
        });
        assert.equal(libreOfficeCalled, true);
        assert.deepEqual(pdf, officePdf);

        (service as any).tryExportPdfViaLibreOffice = async () => null;
        const fallbackPdf = await service.exportPdf("case-fixed-page", "", {
            translationLayoutDocId: layout.docId,
            translationTargets: {
                seg_translated_1: "Editable translated first paragraph",
                seg_translated_2: "Editable translated second paragraph",
            },
        });
        assert.equal(fallbackPdf.subarray(0, 4).toString("ascii"), "%PDF");
        assert.ok(fallbackPdf.toString("latin1").includes("/Subtype /Image"));
    } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
});

test("translated prose pages clear source text between adjacent OCR blocks", async () => {
    const width = 600;
    const height = 848;
    const sourceImage = await sharp({
        create: { width, height, channels: 3, background: "white" },
    })
        .composite([{
            input: Buffer.from(`<svg width="${width}" height="${height}"><rect x="80" y="250" width="440" height="20" fill="black"/></svg>`),
        }])
        .png()
        .toBuffer();
    const layout: TranslationLayoutDocument = {
        version: 1,
        docId: "doc-prose-cover",
        filename: "prose.pdf",
        source: "gemini_layout",
        pages: [{
            pageNumber: 1,
            width: 1000,
            height: 1000,
            blocks: [
                {
                    id: "paragraph-1",
                    kind: "paragraph",
                    text: "FIRST SOURCE PARAGRAPH",
                    box2d: [120, 150, 200, 850],
                    rotation: 0,
                    readingOrder: 0,
                    translate: true,
                    segmentId: "segment-1",
                },
                {
                    id: "paragraph-2",
                    kind: "paragraph",
                    text: "SECOND SOURCE PARAGRAPH",
                    box2d: [400, 150, 480, 850],
                    rotation: 0,
                    readingOrder: 1,
                    translate: true,
                    segmentId: "segment-2",
                },
            ],
        }],
    };
    const targets: Record<string, string> = {
        "segment-1": "Translated first paragraph",
        "segment-2": "Translated second paragraph",
    };
    const service = new ExportService({} as any);
    const exportedPage = await (service as any).renderTranslatedLayoutExportPageImage(
        { type: "image", buffer: sourceImage, width, height },
        layout.pages[0],
        (block: { segmentId?: string }) => block.segmentId ? targets[block.segmentId] : undefined,
    );
    const gapStats = await sharp(exportedPage.buffer)
        .extract({ left: 250, top: 250, width: 100, height: 20 })
        .stats();

    assert.ok(gapStats.channels[0]!.mean > 240);
});
