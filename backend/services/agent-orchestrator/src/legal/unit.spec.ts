/**
 * Unit Tests — FlowMind DeepAgent Core Modules
 *
 * Tests pure logic without LLM calls or network I/O:
 *   1. VirtualFileSystem read/write/list
 *   2. translate_document.splitIntoSegments (via white-box test)
 *   3. VFS tools (write_file, read_file, write_todos)
 *   4. AgentBus event emission
 *   5. prompts.ts injectContext / buildUnifiedAgentPrompt
 */

import test = require("node:test");
import assert = require("node:assert");

// Unit tests replace the provider transport with deterministic local responses;
// explicit role names keep model routing from depending on a developer .env.
process.env.LEGAL_MODEL_INTENT ||= "test-intent-flash-model";
process.env.LEGAL_MODEL_DRAFTING ||= "test-drafting-model";
process.env.LEGAL_MODEL_UNIFIED ||= "test-unified-flash-model";

test("OA coverage status blocks empty evidence and preserves degraded review state", async () => {
    const { resolveOaCoverageStatus } = await import("./stream/legal-stream");
    assert.strictEqual(resolveOaCoverageStatus({
        oaCoverageManifest: { status: "failed", readableDocumentCount: 0 },
    } as any), "failed");
    assert.strictEqual(resolveOaCoverageStatus({
        oaCoverageManifest: { status: "degraded", readableDocumentCount: 2 },
    } as any), "degraded");
    assert.strictEqual(resolveOaCoverageStatus({
        oaCoverageManifest: { status: "success", readableDocumentCount: 3 },
    } as any), "success");
});

// ─── 1. VirtualFileSystem ────────────────────────────────────────────────────
test("VirtualFileSystem: read/write/list", async (t) => {
    const { FilesystemMiddleware, VirtualFileSystem } = await import("./middleware/filesystem");
    const vfs = new VirtualFileSystem();

    await t.test("write and read back", () => {
        vfs.write("test.txt", "hello world");
        assert.strictEqual(vfs.read("test.txt"), "hello world");
    });

    await t.test("read non-existent returns null", () => {
        assert.strictEqual(vfs.read("missing.txt"), null);
    });

    await t.test("list returns written files", () => {
        vfs.write("a.txt", "A");
        vfs.write("b.txt", "B");
        const files = vfs.list();
        assert.ok(files.includes("a.txt"), "a.txt should be listed");
        assert.ok(files.includes("b.txt"), "b.txt should be listed");
    });

    await t.test("overwrite updates content", () => {
        vfs.write("over.txt", "v1");
        vfs.write("over.txt", "v2");
        assert.strictEqual(vfs.read("over.txt"), "v2");
    });

    await t.test("middleware preserves string user input", async () => {
        const mw = new FilesystemMiddleware();
        const input = "```json:oa_selected_option\n{}\n```";
        const processed = await mw.preProcess({ threadId: "t1", workspaceId: "w1", agentId: "a1" }, input);
        assert.strictEqual(processed, input);
    });
});

// ─── 1.5 Segmented translation planner ───────────────────────────────────────
test("Segmented translation: segmentation and batching", async (t) => {
    const {
        buildSegments,
        buildSegmentsFromLayout,
        buildBatches,
        buildTranslationBatchMessages,
        estimateTranslationOutputTokens,
        initializeTranslationDraftSegments,
        isLanguageNeutralIdentifierText,
        reconcileTranslationSegments,
        shouldDeferUnchangedTranslation,
        scopeSelectionPayload,
        stableJsonParse,
        translationProgressPercent,
    } = await import("./tasks/segmented-translation");

    await t.test("maps visual layout blocks to stable translation segments without flattening columns", () => {
        const result = buildSegmentsFromLayout({
            version: 1,
            docId: "doc-layout",
            filename: "patent.pdf",
            source: "gemini_layout",
            pages: [{
                pageNumber: 1,
                width: 1000,
                height: 1000,
                blocks: [
                    { id: "title", kind: "title", text: "PATENT APPLICATION", box2d: [40, 80, 110, 700], rotation: 0, readingOrder: 0, translate: true, style: { bold: true, fontScale: "xl" } },
                    { id: "left", kind: "paragraph", text: "Left column.", box2d: [160, 70, 420, 470], rotation: 0, readingOrder: 1, translate: true },
                    { id: "right", kind: "paragraph", text: "Right column.", box2d: [160, 530, 420, 930], rotation: 0, readingOrder: 2, translate: true },
                    { id: "barcode", kind: "barcode", text: "", box2d: [10, 700, 50, 950], rotation: 0, readingOrder: 3, translate: false },
                ],
            }],
        });

        assert.deepStrictEqual(result.segments.map(segment => segment.source), [
            "PATENT APPLICATION",
            "Left column.",
            "Right column.",
        ]);
        assert.deepStrictEqual(result.segments.map(segment => segment.box2d), [
            [40, 80, 110, 700],
            [160, 70, 420, 470],
            [160, 530, 420, 930],
        ]);
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks[3]?.segmentId, undefined);
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks[1]?.segmentId, "seg_0002");
    });

    await t.test("repairs a two-column patent reading order before assigning segment ids", () => {
        const result = buildSegmentsFromLayout({
            version: 1,
            docId: "doc-scrambled-columns",
            source: "gemini_layout",
            pages: [{
                pageNumber: 15,
                width: 1000,
                height: 1000,
                blocks: [
                    { id: "right-1", kind: "paragraph", text: "[0010] Right one.", box2d: [80, 530, 150, 920], rotation: 0, readingOrder: 0, translate: true },
                    { id: "right-2", kind: "paragraph", text: "[0011] Right two.", box2d: [180, 530, 250, 920], rotation: 0, readingOrder: 1, translate: true },
                    { id: "right-3", kind: "paragraph", text: "[0012] Right three.", box2d: [280, 530, 350, 920], rotation: 0, readingOrder: 2, translate: true },
                    { id: "left-1", kind: "paragraph", text: "[0001] Left one.", box2d: [250, 80, 320, 470], rotation: 0, readingOrder: 3, translate: true },
                    { id: "left-2", kind: "paragraph", text: "[0002] Left two.", box2d: [350, 80, 420, 470], rotation: 0, readingOrder: 4, translate: true },
                    { id: "summary", kind: "heading", text: "SUMMARY OF THE INVENTION", box2d: [480, 120, 535, 430], rotation: 0, readingOrder: 16, translate: true },
                    { id: "title", kind: "title", text: "INFORMATION PROCESSING APPARATUS", box2d: [35, 95, 110, 455], rotation: 0, readingOrder: 17, translate: true },
                    { id: "background", kind: "heading", text: "BACKGROUND OF THE INVENTION", box2d: [145, 125, 200, 425], rotation: 0, readingOrder: 18, translate: true },
                ],
            }],
        });

        assert.deepStrictEqual(result.segments.map(segment => segment.layoutBlockId), [
            "title",
            "background",
            "left-1",
            "left-2",
            "summary",
            "right-1",
            "right-2",
            "right-3",
        ]);
        assert.strictEqual(result.segments[0]?.headingLevel, 1);
        assert.strictEqual(result.segments[1]?.headingLevel, 2);
    });

    await t.test("coalesces patent OCR line boxes into one semantic paragraph block", () => {
        const result = buildSegmentsFromLayout({
            version: 1,
            docId: "doc-patent-lines",
            filename: "patent.pdf",
            source: "gemini_layout",
            pages: [{
                pageNumber: 14,
                width: 1000,
                height: 1000,
                blocks: [
                    { id: "p110-line-1", kind: "paragraph", text: "[0110] 当电流流经蓄电池单池时", box2d: [120, 55, 145, 945], rotation: 0, readingOrder: 0, translate: true },
                    { id: "p110-line-2", kind: "paragraph", text: "根据上述数值相应地恒定设置", box2d: [148, 55, 173, 945], rotation: 0, readingOrder: 1, translate: true },
                    { id: "p110-line-3", kind: "paragraph", text: "空载电压为3.5V。", box2d: [176, 55, 201, 620], rotation: 0, readingOrder: 2, translate: true },
                    { id: "p111-line-1", kind: "paragraph", text: "[0111] 上述电压值适用于单个蓄电池单池。", box2d: [218, 55, 243, 945], rotation: 0, readingOrder: 3, translate: true },
                ],
            }],
        });

        assert.deepStrictEqual(result.segments.map(segment => segment.source), [
            "[0110] 当电流流经蓄电池单池时根据上述数值相应地恒定设置空载电压为3.5V。",
            "[0111] 上述电压值适用于单个蓄电池单池。",
        ]);
        assert.deepStrictEqual(result.segments[0]?.box2d, [120, 55, 201, 945]);
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks.length, 2);
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks[0]?.segmentId, "seg_0001");
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks[1]?.segmentId, "seg_0002");
    });

    await t.test("keeps compact layout rows and the next patent paragraph separate", () => {
        const result = buildSegmentsFromLayout({
            version: 1,
            docId: "doc-layout-rows",
            source: "gemini_layout",
            pages: [{
                pageNumber: 1,
                width: 1000,
                height: 1000,
                blocks: [
                    { id: "name", kind: "paragraph", text: "姓名：张三", box2d: [100, 80, 125, 700], rotation: 0, readingOrder: 0, translate: true },
                    { id: "phone", kind: "paragraph", text: "电话：12345678", box2d: [128, 80, 153, 700], rotation: 0, readingOrder: 1, translate: true },
                    { id: "p1", kind: "paragraph", text: "[0001] 第一段。", box2d: [170, 80, 195, 920], rotation: 0, readingOrder: 2, translate: true },
                    { id: "p2", kind: "paragraph", text: "[0002] 第二段。", box2d: [198, 80, 223, 920], rotation: 0, readingOrder: 3, translate: true },
                ],
            }],
        });

        assert.deepStrictEqual(result.segments.map(segment => segment.source), [
            "姓名：张三",
            "电话：12345678",
            "[0001] 第一段。",
            "[0002] 第二段。",
        ]);
    });

    await t.test("keeps table cells and translatable header/footer text as separate segments", () => {
        const result = buildSegmentsFromLayout({
            version: 1,
            docId: "doc-structured-page",
            source: "gemini_layout",
            pages: [{
                pageNumber: 1,
                width: 1000,
                height: 1000,
                blocks: [
                    { id: "header", kind: "header", text: "国家知识产权局", box2d: [20, 250, 80, 750], rotation: 0, readingOrder: 0, translate: true },
                    {
                        id: "cell-1",
                        kind: "table",
                        text: "文件名称",
                        box2d: [250, 100, 320, 700],
                        rotation: 0,
                        readingOrder: 1,
                        translate: true,
                        tableCell: { tableId: "t1", rowIndex: 0, columnIndex: 0, rowSpan: 1, columnSpan: 1 },
                    },
                    { id: "footer-page", kind: "footer", text: "1", box2d: [930, 480, 970, 520], rotation: 0, readingOrder: 2, translate: false },
                ],
            }],
        });

        assert.deepStrictEqual(result.segments.map(segment => [segment.source, segment.layoutKind]), [
            ["国家知识产权局", "header"],
            ["文件名称", "table"],
        ]);
        assert.deepStrictEqual(
            result.layoutDocument.pages[0]?.blocks[1]?.tableCell,
            { tableId: "t1", rowIndex: 0, columnIndex: 0, rowSpan: 1, columnSpan: 1 },
        );
        assert.strictEqual(result.layoutDocument.pages[0]?.blocks[2]?.segmentId, undefined);
    });

    await t.test("preserves code blocks containing double newlines as a single segment", () => {
        const input = [
            "Paragraph before.",
            "",
            "```mermaid",
            "graph TD",
            "A[Bit] --> B[Bytes]",
            "",
            "classDef default fill:#f9f,stroke:#333,stroke-width:4px;",
            "```",
            "",
            "Paragraph after."
        ].join("\n");
        const segments = buildSegments(input);
        assert.strictEqual(segments.length, 3);
        assert.strictEqual(segments[0]?.source, "Paragraph before.");
        assert.ok(segments[1]?.source.startsWith("```mermaid"));
        assert.ok(segments[1]?.source.endsWith("```"));
        assert.strictEqual(segments[2]?.source, "Paragraph after.");
    });

    await t.test("segments heading/list/table conservatively", () => {
        const input = [
            "# Title",
            "",
            "This is a paragraph.",
            "",
            "- item one",
            "- item two",
            "",
            "| col1 | col2 |",
            "| --- | --- |",
            "| a | b |",
        ].join("\n");
        const segments = buildSegments(input);
        assert.ok(segments.some((s: any) => s.type === "heading"));
        assert.ok(segments.some((s: any) => s.type === "list_item"));
        assert.ok(segments.some((s: any) => s.type === "table_row"));
        assert.strictEqual(segments[0]?.id, "seg_0001");
        assert.strictEqual(segments[0]?.source, "Title");
        assert.strictEqual(segments[0]?.headingLevel, 1);
    });

    await t.test("accepts language-neutral patent identifiers as faithful pass-through text", () => {
        assert.equal(isLanguageNeutralIdentifierText("102013204510.7 2013.03.15 DE"), true);
        assert.equal(isLanguageNeutralIdentifierText("H02J 7/00 (2006.01)"), true);
        assert.equal(isLanguageNeutralIdentifierText("CN 104052102 A"), true);
        assert.equal(isLanguageNeutralIdentifierText("- Ed= -COOO1 AO1. MXF 154 = COOOAO2. MXF 155 E. COOO1 AO3. MXF"), true);
        assert.equal(isLanguageNeutralIdentifierText("145 EOOO2 171 - N- EOOO2EO"), true);
        assert.equal(isLanguageNeutralIdentifierText("- Ed=- EO002PO1. SM 174-d= E0002101. PPF"), true);
        assert.equal(isLanguageNeutralIdentifierText("BATTERY MODULE 2013"), false);
        assert.equal(isLanguageNeutralIdentifierText("蓄电池模块 2013"), false);
        assert.equal(isLanguageNeutralIdentifierText("The system stores metadata in 2004."), false);
        assert.equal(isLanguageNeutralIdentifierText("Fig. 2 shows the processing flow"), false);
    });

    await t.test("pre-seeds diagram/file identifiers so omitted provider rows cannot break reconciliation", () => {
        const sources = [
            "- Ed= -COOO1 AO1. MXF 154 = COOOAO2. MXF 155 E. COOO1 AO3. MXF",
            "145 EOOO2 171 - N- EOOO2EO",
            "- Ed=- EO002PO1. SM 174-d= E0002101. PPF",
        ];
        const segments = sources.map((source, index) => ({
            id: `seg_${String(index + 1).padStart(4, "0")}`,
            order: index,
            type: "paragraph" as const,
            source,
        }));
        const seeded = initializeTranslationDraftSegments(segments, {}, "zh");

        assert.equal(Object.keys(seeded.draftSegments).length, 3);
        assert.deepEqual(seeded.passThroughSegmentIds, ["seg_0001", "seg_0002", "seg_0003"]);
        assert.equal(seeded.draftSegments.seg_0001?.target, sources[0]);
    });

    await t.test("defers unchanged prose until exhaustive recovery but keeps the final one-to-one mapping", () => {
        const source = "An information processing apparatus for reproducing metadata.";
        assert.equal(shouldDeferUnchangedTranslation(source, source, "zh"), true);
        assert.equal(shouldDeferUnchangedTranslation(source, source, "zh", true), false);
        assert.equal(shouldDeferUnchangedTranslation("US 2004/0267698 A1", "US 2004/0267698 A1", "zh"), false);
        assert.equal(shouldDeferUnchangedTranslation(source, "一种用于再现元数据的信息处理装置。", "zh"), false);
    });

    await t.test("keeps heading semantics as metadata without leaking markdown markers into translation text", () => {
        const segments = buildSegments("### Compact heading\n\nBody copy.");
        const batch = buildBatches(segments, 20_000, 1_000, 6)[0]!;
        const built = buildTranslationBatchMessages(batch, segments, "zh", [], "");
        const payload = JSON.parse(String(built.messages[built.messages.length - 1]?.content || "{}"));

        assert.strictEqual(segments[0]?.source, "Compact heading");
        assert.strictEqual(segments[0]?.headingLevel, 3);
        assert.strictEqual(payload.segments[0]?.source, "Compact heading");
        assert.strictEqual(payload.segments[0]?.headingLevel, 3);
        assert.ok(built.systemPrompt.includes("never prepend # markers"));
    });

    await t.test("accepts one complete translation object when the provider appends an extra closing brace", () => {
        const parsed = stableJsonParse(
            '{"translations":{"seg_0001":"Value with a } symbol","seg_0002":"Second value"}}}',
        );
        assert.deepEqual(parsed, {
            translations: {
                seg_0001: "Value with a } symbol",
                seg_0002: "Second value",
            },
        });
    });

    await t.test("recognizes compact Chinese and Roman outline headings without promoting body list sentences", () => {
        const input = [
            "一、职位与职责",
            "",
            "本段正文完整结束。",
            "",
            "(二)归属计划",
            "",
            "（一）申请人应当在期限内提交材料。",
            "",
            "IV. Confidentiality",
        ].join("\n");
        const segments = buildSegments(input);

        assert.deepEqual(
            segments.map(segment => ({ source: segment.source, type: segment.type, level: segment.headingLevel })),
            [
                { source: "一、职位与职责", type: "heading", level: 2 },
                { source: "本段正文完整结束。", type: "paragraph", level: undefined },
                { source: "(二)归属计划", type: "heading", level: 3 },
                { source: "（一）申请人应当在期限内提交材料。", type: "paragraph", level: undefined },
                { source: "IV. Confidentiality", type: "heading", level: 2 },
            ],
        );
    });

    await t.test("buildSegments extracts page markers as metadata", () => {
        const input = [
            "<§§FM_PAGE:1§§>",
            "First paragraph.",
            "",
            "<§§FM_PAGE:2§§> Second paragraph.",
            "",
            "<§§FM_PAGE:3§§>",
            "- list item one",
            "- list item two",
        ].join("\n");
        const segments = buildSegments(input);
        assert.equal(segments.length, 4);
        assert.equal(segments[0]?.source, "First paragraph.");
        assert.equal(segments[1]?.source, "Second paragraph.");
        assert.equal(segments[2]?.source, "- list item one");
        assert.equal(segments[0]?.pageNumber, 1);
        assert.equal(segments[1]?.pageNumber, 2);
        assert.equal(segments[2]?.pageNumber, 3);
        assert.equal(segments[3]?.pageNumber, 3);
        assert.equal(segments.every((s: any) => typeof s.pageNumber === "number"), true);
        assert.ok(!segments.some((s: any) => s.source.includes("FM_PAGE")));
    });

    await t.test("removes nested vision markers and OCR wrapper headings", () => {
        const input = [
            "<§§FM_PAGE:2§§>",
            "[VISION_PAGE:1]",
            "**Extract Body Text**",
            "Actual document content.",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments.length, 1);
        assert.equal(segments[0]?.source, "Actual document content.");
        assert.equal(segments[0]?.pageNumber, 2);
        assert.ok(!segments[0]?.source.includes("VISION_PAGE"));
        assert.ok(!segments[0]?.source.includes("Extract Body Text"));
    });

    await t.test("preserves compact resume layout rows while joining wrapped prose", () => {
        const input = [
            "<§§FM_PAGE:1§§>",
            "赵亮",
            "求职意向: Agent 开发工程师",
            "电话: 15327848221",
            "邮箱: 1812682747@qq.com",
            "",
            "教育背景 Education",
            "2021.09-2025.06",
            "武昌理工学院",
            "计算机科学与技术/本科",
            "",
            "项目描述:",
            "面向企业研发团队的技术提案评审场景，设计并落地多 Agent 协同评审系统，解决新人缺少评审路径、",
            "资深开发者评审负担重、标准不统一、历史问题难复用等问题。",
        ].join("\n");
        const segments = buildSegments(input);

        assert.deepEqual(
            segments.slice(0, 9).map((segment: any) => segment.source),
            [
                "赵亮",
                "求职意向: Agent 开发工程师",
                "电话: 15327848221",
                "邮箱: 1812682747@qq.com",
                "教育背景 Education",
                "2021.09-2025.06",
                "武昌理工学院",
                "计算机科学与技术/本科",
                "项目描述:",
            ],
        );
        assert.equal(segments[9]?.source, "面向企业研发团队的技术提案评审场景，设计并落地多 Agent 协同评审系统，解决新人缺少评审路径、 资深开发者评审负担重、标准不统一、历史问题难复用等问题。");
        assert.ok(segments.every((segment: any) => segment.pageNumber === 1));
    });

    await t.test("joins patent OCR physical wraps instead of treating every short line as a paragraph", () => {
        const input = [
            "<§§FM_PAGE:1§§>",
            "23-1621P/WO14485",
            "230369PCT",
            "-1-",
            "认证方法和设备",
            "5",
            "技术领域",
            "本申请涉及通信领域，更具体地，涉及一种认证方法、设备、计算机可读存储介质及计算机程序",
            "产品及计算机程序。",
            "背景技术",
            "在相关技术中，认证过程使用的计算函数复杂度较高，且密钥架构较复杂。然而，一些设",
            "备，例如零功耗设备的计算处理能力有限，其执行认证协议的运行时间长，功耗大，若采用",
            "与现有技术中相同的认证过程，会使得零功耗设备的可用性较差，例如可能出现在零功耗设备的",
            "能量耗尽前仍未完成通信任务等情况。因此，如何能够使得零功耗设备实现认证的同时，满足低能",
            "10 耗和低延迟需求，是需要解决的技术问题。",
            "发明内容",
        ].join("\n");
        const segments = buildSegments(input);

        assert.ok(segments.length < 12, `expected semantic blocks, received ${segments.length}`);
        assert.ok(segments.some((segment: any) => segment.source.includes("计算机程序 产品及计算机程序。")));
        assert.ok(segments.some((segment: any) => segment.source.includes("一些设 备，例如零功耗设备")));
        assert.ok(!segments.some((segment: any) => segment.source === "备，例如零功耗设备的计算处理能力有限，其执行认证协议的运行时间长，功耗大，若采用"));
    });

    await t.test("keeps the screenshot patent sentence in one segment across a visual soft wrap", () => {
        const segments = buildSegments([
            "本申请实施例还提供一种第一设备,包括:处理器、与处理器通信的存储器,存储器用于存储",
            "指令,当指令被所述处理器执行时,所述指令使所述第一设备执行上述方法。",
        ].join("\n"));

        assert.equal(segments.length, 1);
        assert.equal(
            segments[0]?.source,
            "本申请实施例还提供一种第一设备,包括:处理器、与处理器通信的存储器,存储器用于存储 指令,当指令被所述处理器执行时,所述指令使所述第一设备执行上述方法。",
        );
    });

    await t.test("reconciles every expected segment id and exposes omissions before success", () => {
        const sourceSegments = buildSegments(["First paragraph.", "", "Second paragraph."].join("\n"));
        const completeDraft = Object.fromEntries(sourceSegments.map(segment => [segment.id, {
            target: `translated ${segment.id}`,
            status: "translated" as const,
            batchId: "batch_1",
            updatedAt: new Date().toISOString(),
        }]));
        const passed = reconcileTranslationSegments({
            sourceSegments,
            expectedSegments: sourceSegments,
            plannedSegmentIds: sourceSegments.map(segment => segment.id),
            draftSegments: completeDraft,
            outputOccurrences: sourceSegments.map(segment => segment.id),
            sourceExtractionAudits: [{
                version: 1,
                docId: "doc_1",
                filename: "source.docx",
                parseMode: "exact",
                strategy: "office_native_with_graphics_ocr",
                status: "passed",
                inputObjectCount: 2,
                eligibleInputCount: 1,
                completedInputIds: ["graphic-object-2"],
                textDetectedInputIds: ["graphic-object-2"],
                skippedByPolicyInputIds: ["graphic-object-1"],
                failedInputIds: [],
                failures: [],
                circuitBreakerOpened: false,
                retryable: true,
                sourceCharacterCount: 32,
                checkedAt: new Date().toISOString(),
            }],
        });
        assert.equal(passed.status, "passed");
        assert.equal(passed.sourceSegmentCount, 2);
        assert.equal(passed.outputSegmentCount, 2);
        assert.deepEqual(passed.missingOutputSegmentIds, []);
        assert.deepEqual(passed.skippedByExtractionPolicyInputIds, ["doc_1:graphic-object-1"]);

        const failed = reconcileTranslationSegments({
            sourceSegments,
            expectedSegments: sourceSegments,
            plannedSegmentIds: sourceSegments.map(segment => segment.id),
            draftSegments: { [sourceSegments[0]!.id]: completeDraft[sourceSegments[0]!.id]! },
            outputOccurrences: [sourceSegments[0]!.id, sourceSegments[0]!.id],
        });
        assert.equal(failed.status, "failed");
        assert.deepEqual(failed.missingOutputSegmentIds, [sourceSegments[1]!.id]);
        assert.deepEqual(failed.duplicateOutputSegmentIds, [sourceSegments[0]!.id]);
    });

    await t.test("keeps OCR-wrapped bullet continuations in one logical markdown segment", () => {
        const input = [
            "- Intelligent routing automatically decides Re-Research / Revise / Complete paths; when there exists",
            "",
            "a key gap, it falls back to DeepScout for supplementary research.",
            "",
            "- Tool integration and knowledge base construction.",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments.length, 2);
        assert.equal(segments[0]?.type, "list_item");
        assert.equal(
            segments[0]?.source,
            "- Intelligent routing automatically decides Re-Research / Revise / Complete paths; when there exists a key gap, it falls back to DeepScout for supplementary research.",
        );
        assert.equal(segments[1]?.id, "seg_0002");
    });

    await t.test("joins high-confidence OCR paragraph wraps, including an adjacent page, without losing text", () => {
        const input = [
            "<§§FM_PAGE:1§§>",
            "薪资发放:每月固定日期以银行转账方式发放,具体日期以",
            "",
            "<§§FM_PAGE:2§§>",
            "公司薪酬制度为准。依法缴纳的个人所得税由公司代扣代缴。",
            "",
            "三、期权激励承诺",
            "",
            "期权自您实际入职之日起，按以下计划逐年归属，归属须以您持续在职并",
            "",
            "达成当年团队业务目标为前提:",
            "",
            "1. 入职满第 12 个月:归属 5%;",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments.length, 4);
        assert.equal(
            segments[0]?.source,
            "薪资发放:每月固定日期以银行转账方式发放,具体日期以公司薪酬制度为准。依法缴纳的个人所得税由公司代扣代缴。",
        );
        assert.equal(segments[0]?.pageNumber, 1);
        assert.deepEqual(
            { source: segments[1]?.source, type: segments[1]?.type, level: segments[1]?.headingLevel },
            { source: "三、期权激励承诺", type: "heading", level: 2 },
        );
        assert.equal(segments[1]?.pageNumber, 2);
        assert.equal(
            segments[2]?.source,
            "期权自您实际入职之日起，按以下计划逐年归属，归属须以您持续在职并达成当年团队业务目标为前提:",
        );
        assert.equal(segments[3]?.source, "1. 入职满第 12 个月:归属 5%;");
        assert.deepEqual(segments.map(segment => segment.id), ["seg_0001", "seg_0002", "seg_0003", "seg_0004"]);
        const withoutPageMarkers = input.replace(/<§§FM_PAGE:\d+§§>/g, "").replace(/\s+/g, "");
        const rebuiltText = segments.map(segment => segment.source).join("").replace(/\s+/g, "");
        assert.equal(rebuiltText, withoutPageMarkers);
    });

    await t.test("repairs a wrapped CJK word and keeps real compact fields and list boundaries separate", () => {
        const input = [
            "参照物，再引入对比文件3的测距测角方案。那么组合后的方案将面临以下无",
            "法克服的障碍:",
            "",
            "这是一个足够长但没有句末标点的填写说明用于验证真实字段不会被吞并",
            "",
            "姓名: 张三",
            "",
            "以下材料必须逐项提供:",
            "",
            "- 身份证明",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments[0]?.source, "参照物，再引入对比文件3的测距测角方案。那么组合后的方案将面临以下无法克服的障碍:");
        assert.equal(segments[1]?.source, "这是一个足够长但没有句末标点的填写说明用于验证真实字段不会被吞并");
        assert.equal(segments[2]?.source, "姓名: 张三");
        assert.equal(segments[3]?.source, "以下材料必须逐项提供:");
        assert.equal(segments[4]?.type, "list_item");
    });

    await t.test("joins the reported long-sentence storage instruction wrap into one segment", () => {
        const input = [
            "本申请实施例还提供一种第一设备,包括:处理器、与处理器通信的存储器,存储器用于存储",
            "",
            "指令,当指令被所述处理器执行时,所述指令使所述第一设备执行上述方法。",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments.length, 1);
        assert.equal(
            segments[0]?.source,
            "本申请实施例还提供一种第一设备,包括:处理器、与处理器通信的存储器,存储器用于存储指令,当指令被所述处理器执行时,所述指令使所述第一设备执行上述方法。",
        );
    });

    await t.test("preserves a numbered section title before its nested bullet list", () => {
        const input = [
            "- 智能路由：自动决策 Re-Research / Revise / Complete 路径；当存在",
            "",
            "关键缺口时回退 DeepScout 补充调研；当结论部分可采纳时触发条件修订 2. 工具集成与知识库构建",
            "",
            "- 本地知识库：搭建 Milvus 向量知识库。",
        ].join("\n");
        const segments = buildSegments(input);

        assert.equal(segments.length, 3);
        assert.equal(segments[0]?.type, "list_item");
        assert.ok(segments[0]?.source.endsWith("当结论部分可采纳时触发条件修订"));
        assert.equal(segments[1]?.type, "heading");
        assert.equal(segments[1]?.headingLevel, 2);
        assert.equal(segments[1]?.source, "2. 工具集成与知识库构建");
        assert.equal(segments[2]?.type, "list_item");
    });

    await t.test("batches preserve order and stay non-empty", () => {
        const input = Array.from({ length: 16 }, (_, i) => `Paragraph ${i + 1}: this is sample content.`).join("\n\n");
        const segments = buildSegments(input);
        const batches = buildBatches(segments, 800, 200, 5);
        assert.ok(batches.length > 1, "Should split into multiple batches under small budget");
        assert.ok(batches.every((b: any) => b.segmentIds.length > 0), "Every batch should contain at least one segment");
        assert.ok(batches.every((b: any) => b.segmentIds.length <= 5), "Every batch should respect the segment count cap");
        const flattened = batches.flatMap((b: any) => b.segmentIds);
        assert.strictEqual(flattened.length, segments.length, "All segments should be covered");
        assert.strictEqual(new Set(flattened).size, segments.length, "No segment should be duplicated");
    });

    await t.test("batches stay below the practical output ceiling for dense figure text", () => {
        const segments = Array.from({ length: 23 }, (_, index) => ({
            id: `seg_${String(index + 1).padStart(4, "0")}`,
            order: index,
            type: "paragraph" as const,
            source: index % 3 === 0
                ? `图示步骤 ${index + 1}`
                : "第二网元接收认证消息并基于共享密钥完成认证信息校验",
        }));
        const batches = buildBatches(segments, 6000, 2000, 24, 900);
        const flattened = batches.flatMap(batch => batch.segmentIds);

        assert.ok(batches.length > 1, "Dense figure text should not be sent as one oversized JSON batch");
        assert.deepEqual(flattened, segments.map(segment => segment.id));
    });

    await t.test("progress never reports 100 percent before every segment exists", () => {
        assert.equal(translationProgressPercent(1469, 1472), 99);
        assert.equal(translationProgressPercent(1472, 1472), 100);
    });

    await t.test("batch and scope prompts stay bounded for long documents", () => {
        const input = [
            "# Background",
            ...Array.from({ length: 1944 }, (_, index) => `Paragraph ${index + 1} with compact source text.`),
        ].join("\n\n");
        const segments = buildSegments(input);
        const batches = buildBatches(segments);
        const firstSegments = segments.filter(segment => batches[0]!.segmentIds.includes(segment.id));
        const built = buildTranslationBatchMessages(batches[0]!, firstSegments, "zh", [], "");
        const payload = JSON.parse(String(built.messages[1]?.content || "{}"));
        const scope = scopeSelectionPayload(segments, "Translate the background section");

        assert.equal(payload.sections, undefined);
        assert.deepEqual(payload.sectionPath, []);
        assert.ok(batches[0]!.segmentIds.length > 6);
        assert.ok(String(built.messages[1]?.content || "").length < 12_000);
        assert.ok(scope.ranges.length < 100);
        assert.ok(JSON.stringify(scope).length < 40_000);
        assert.ok(estimateTranslationOutputTokens(firstSegments) < 8192);
    });

    await t.test("actual batch prompt caps glossary at 80, resolves conflicts, and injects style", () => {
        const source = Array.from({ length: 100 }, (_, index) => `term${index}`).join(" ");
        const segments = buildSegments(source);
        const batch = buildBatches(segments, 20_000, 1_000, 6)[0]!;
        const glossary: any[] = Array.from({ length: 100 }, (_, index) => ({
            terms: { en: `term${index}`, zh: `术语${index}` },
            confirmationLevel: "confirmed",
            isPreferred: true,
            version: 1,
        }));
        glossary.unshift({
            terms: { en: "term0", zh: "错误译法" },
            confirmationLevel: "suggested",
            isPreferred: false,
            version: 9,
        });
        const built = buildTranslationBatchMessages(batch, segments, "zh", glossary, "Prefer concise semicolon-separated claim clauses.");
        assert.equal(built.glossarySelection.selected.length, 80);
        assert.equal(built.glossarySelection.selected.find(term => term.source === "term0")?.target, "术语0");
        assert.ok(built.systemPrompt.includes("Prefer concise semicolon-separated claim clauses."));
        assert.equal(built.messages[0]?.content, built.systemPrompt);
    });
});

test("Translation completion report: summarizes bounded canvas evidence", async () => {
    const { buildTranslationCompletionReport, deriveTranslationDocumentTitle } = await import("./tasks/translation-report");
    const segments = [
        { id: "seg_0001", order: 0, type: "heading", source: "Agent Architecture" },
        { id: "seg_0002", order: 1, type: "list_item", source: "- Intelligent routing and evidence review" },
        { id: "seg_0003", order: 2, type: "heading", source: "Knowledge Base Construction" },
    ];
    const draftSegments = {
        seg_0001: { target: "智能体架构", status: "translated" },
        seg_0002: { target: "- 智能路由与证据审查", status: "translated" },
        seg_0003: { target: "知识库构建", status: "translated" },
    };
    const report = buildTranslationCompletionReport([{
        id: "resume",
        title: "Candidate Resume.pdf",
        text: "source body",
        draft: "translated body",
        segmentsJson: JSON.stringify(segments),
        draftSegmentsJson: JSON.stringify(draftSegments),
    }], "zh", "success");

    assert.equal(report.documentCount, 1);
    assert.equal(report.documents[0]?.segmentCount, 3);
    assert.equal(report.documents[0]?.translatedCount, 3);
    assert.deepEqual(report.documents[0]?.headings, ["Agent Architecture", "Knowledge Base Construction"]);
    assert.ok(report.documents[0]?.representativeSegments.some(segment => segment.targetPreview.includes("智能体架构")));
    assert.equal(deriveTranslationDocumentTitle(report.documents[0]!), "Agent Architecture");
    assert.ok(JSON.stringify(report).length < 5000);
});

// ─── 2. VFS Tools ────────────────────────────────────────────────────────────
test("VFS Tools: write_file / read_file / write_todos", async (t) => {
    const { write_file, write_canvas_artifacts, read_file, write_todos } = await import("./tools");

    await t.test("write_file stores content in VFS", async () => {
        const result = await write_file.execute({ path: "draft.txt", content: "Legal draft content" });
        assert.strictEqual(result.status, "written");
        assert.strictEqual(result.path, "draft.txt");
        assert.ok(result.bytes > 0);
    });

    await t.test("read_file retrieves VFS content", async () => {
        await write_file.execute({ path: "facts.txt", content: "Fact 1\nFact 2" });
        const result = await read_file.execute({ path: "facts.txt" });
        assert.ok(result.content.includes("Fact 1"));
    });

    await t.test("read_file returns error for missing file", async () => {
        const result = await read_file.execute({ path: "nonexistent.txt" });
        assert.ok(result.error, "Should return error for missing file");
    });

    await t.test("write_file requires path", async () => {
        const result = await write_file.execute({ path: "", content: "x" });
        assert.ok(result.error, "Should return error when path is empty");
    });

    await t.test("write_canvas_artifacts stores model-selected artifacts", async () => {
        const result = await write_canvas_artifacts.execute({
            intent: "document_drafting",
            artifacts: [
                { title: "法律意见书", kind: "legal_opinion", content: "Legal opinion body" },
                { title: "修改说明", kind: "memo", content: "Amendment memo body" },
            ],
        });
        assert.strictEqual(result.status, "written");
        const stored = await read_file.execute({ path: "canvas_artifacts.json" });
        const parsed = JSON.parse(stored.content);
        assert.strictEqual(parsed.intent, "document_drafting");
        assert.strictEqual(parsed.artifacts.length, 2);
        assert.strictEqual(parsed.artifacts[1].title, "修改说明");
    });

    await t.test("write_canvas_artifacts requires at least one artifact", async () => {
        const result = await write_canvas_artifacts.execute({ artifacts: [] });
        assert.ok(result.error, "Should reject empty artifact packages");
    });

    await t.test("write_canvas_artifacts blocks direct OA drafting", async () => {
        const result = await write_canvas_artifacts.execute({
            intent: "oa_drafting",
            artifacts: [
                { title: "意见陈述书", kind: "oa_opinion", content: "opinion" },
            ],
        });
        assert.ok(result.error);
        assert.ok(String(result.error).includes("draft_oa_reply"));
    });

    await t.test("write_todos formats numbered list", async () => {
        const result = await write_todos.execute({ todos: ["Task A", "Task B", "Task C"] });
        assert.strictEqual(result.status, "updated");
        assert.strictEqual(result.count, 3);
    });
});

test("OA artifact mapper: kind/title mapping and ambiguity handling", async (t) => {
    const { mapOaArtifactsToDualDocs, normalizeCanvasArtifacts } = await import("./oa-artifacts");

    await t.test("maps dual docs by kind", () => {
        const artifacts = normalizeCanvasArtifacts([
            { title: "文档A", kind: "oa_opinion", content: "opinion body" },
            { title: "文档B", kind: "oa_claims", content: "claims body" },
        ]);
        const mapped = mapOaArtifactsToDualDocs(artifacts);
        assert.strictEqual(mapped.opinionResponse, "opinion body");
        assert.strictEqual(mapped.claimsAmendment, "claims body");
    });

    await t.test("maps opinion only by title fallback", () => {
        const artifacts = normalizeCanvasArtifacts([
            { title: "意见陈述书", kind: "document", content: "opinion only" },
        ]);
        const mapped = mapOaArtifactsToDualDocs(artifacts);
        assert.strictEqual(mapped.opinionResponse, "opinion only");
        assert.strictEqual(mapped.claimsAmendment, "");
    });

    await t.test("maps claims only by title fallback", () => {
        const artifacts = normalizeCanvasArtifacts([
            { title: "权利要求修改稿", kind: "document", content: "claims only" },
        ]);
        const mapped = mapOaArtifactsToDualDocs(artifacts);
        assert.strictEqual(mapped.opinionResponse, "");
        assert.strictEqual(mapped.claimsAmendment, "claims only");
    });

    await t.test("does not force-map ambiguous title", () => {
        const artifacts = normalizeCanvasArtifacts([
            { title: "修改说明", kind: "memo", content: "memo body" },
        ]);
        const mapped = mapOaArtifactsToDualDocs(artifacts);
        assert.strictEqual(mapped.opinionResponse, "");
        assert.strictEqual(mapped.claimsAmendment, "");
    });
});

test("draft_oa_reply: sanitizes prompt-only control text and risk markers", async (t) => {
    const {
        sanitizeOaDraftInputText,
        normalizeRiskMarkers,
        extractSelectedOaOption,
        buildOaDraftingContextFromReasoning,
        buildOriginalEvidenceContext,
        coerceArtifacts,
        coerceArgumentDraftFromPlainText,
        coerceClaimAmendmentFromPlainText,
        buildArgumentDraftFromText,
        buildClaimAmendmentFromText,
    } = await import("./tools/draft_oa_reply");

    await t.test("removes oa_options blocks and normalizes straight quotes", () => {
        const raw = [
            "策略如下：",
            "```json:oa_options",
            "{\"prompt\":\"围绕\\\"地理情形类型\\\"起草\"}",
            "```",
            "请围绕 \"地理情形类型\" 起草。"
        ].join("\n");
        const sanitized = sanitizeOaDraftInputText(raw);
        assert.ok(!sanitized.includes("json:oa_options"));
        assert.ok(!sanitized.includes("\"地理情形类型\""));
        assert.ok(sanitized.includes("“地理情形类型”"));
    });

    await t.test("converts internal risk markers to existing canvas markup", () => {
        assert.strictEqual(
            normalizeRiskMarkers("[[risk:safe]]地理情形类型[[/risk]]"),
            '<mark risk="safe">地理情形类型</mark>'
        );
    });

    await t.test("extracts the full selected OA option block", () => {
        const selected = extractSelectedOaOption([
            "我确认采用下面这条 OA 策略，请开始正式起草。",
            "```json:oa_selected_option",
            JSON.stringify({
                question: "针对本案驳回意见，您倾向哪种答复策略？",
                selectedOption: {
                    id: "argue",
                    label: "纯争辩",
                    description: "围绕组合动机不足展开",
                    risk: "中等风险",
                    prompt: "请采用纯争辩策略",
                },
            }),
            "```",
        ].join("\n"));
        assert.strictEqual(selected?.id, "argue");
        assert.strictEqual(selected?.description, "围绕组合动机不足展开");
        assert.strictEqual(selected?.risk, "中等风险");
    });

    await t.test("builds Stage 1 context from reasoning report and RAG only", () => {
        const context = buildOaDraftingContextFromReasoning(
            { combinationMotivationAnalysis: [{ verdict: "D1+D2 组合动机不足" }] },
            "专利审查指南相关段落",
            ["4. geminiFileRefs 链路已贯通"],
        );
        assert.ok(context.includes("Stage 0 法律推理结构化报告"));
        assert.ok(context.includes("专利审查指南相关段落"));
        assert.ok(context.includes("geminiFileRefs 链路已贯通"));
    });

    await t.test("builds bounded original evidence context across document blocks", () => {
        const raw = [
            "[附件文档: OA.pdf]",
            `OA-HEAD ${"A".repeat(5_000)} OA-TAIL`,
            "",
            "[附件文档: Claims.docx]",
            `CLAIMS-HEAD ${"B".repeat(5_000)} CLAIMS-TAIL`,
        ].join("\n");

        const evidence = buildOriginalEvidenceContext(raw, 3_000);
        assert.ok(evidence.includes("[附件文档: OA.pdf]"));
        assert.ok(evidence.includes("[附件文档: Claims.docx]"));
        assert.ok(evidence.includes("OA-HEAD"));
        assert.ok(evidence.includes("CLAIMS-TAIL"));
        assert.ok(evidence.includes("中间内容已省略") || evidence.includes("内容过长"));
    });

    await t.test("builds fallback OA canvas artifacts when final package is unavailable", () => {
        const artifacts = coerceArtifacts(
            {},
            {
                argumentWorksheets: [
                    {
                        argumentText: "Argument section one.\n\nArgument section two.",
                    },
                ],
            },
            {
                shouldAmendClaims: true,
                modifiedClaimsText: "1. A device comprising fallback claim text.",
                comparisonRows: [
                    {
                        claimOrFeature: "claim 1",
                        originalText: "old",
                        modifiedText: "new",
                        supportingReference: "spec [0020]",
                        modificationPurpose: "clarify",
                    },
                ],
            }
        );
        assert.equal(artifacts.some((artifact) => artifact.kind === "oa_opinion"), true);
        assert.equal(artifacts.some((artifact) => artifact.kind === "oa_claims"), true);
        assert.ok(artifacts.find((artifact) => artifact.kind === "oa_opinion")?.content.includes("Argument section one"));
    });

    await t.test("coerces plain-text argument draft into a worksheet", () => {
        const fallback = coerceArgumentDraftFromPlainText("Plain argument text");
        assert.equal(fallback?.stageFallback, true);
        assert.equal(fallback?.argumentWorksheets?.[0]?.argumentText, "Plain argument text");
        assert.equal(fallback?.needsClaimAmendment, true);
    });

    await t.test("coerces plain-text claim amendment into modified claims", () => {
        const fallback = coerceClaimAmendmentFromPlainText("1. A fallback amended claim.");
        assert.equal(fallback?.stageFallback, true);
        assert.equal(fallback?.shouldAmendClaims, true);
        assert.equal(fallback?.modifiedClaimsText, "1. A fallback amended claim.");
    });

    await t.test("builds normal text-stage argument draft without fallback flags", () => {
        const draft = buildArgumentDraftFromText("### 关于权利要求1\n\n【事实对照】D1 未公开二次采样。");
        assert.equal(draft?.stageMode, "text");
        assert.equal(draft?.stageFallback, undefined);
        assert.ok(draft?.argumentWorksheets?.[0]?.argumentText.includes("事实对照"));
    });

    await t.test("builds normal text-stage claim amendment and honors no-amendment marker", () => {
        const amended = buildClaimAmendmentFromText("1. 一种巡检方法，其特征在于...");
        assert.equal(amended.stageMode, "text");
        assert.equal(amended.shouldAmendClaims, true);
        assert.ok(amended.modifiedClaimsText.includes("巡检方法"));

        const noAmendment = buildClaimAmendmentFromText("NO_CLAIM_AMENDMENT");
        assert.equal(noAmendment.shouldAmendClaims, false);
        assert.equal(noAmendment.modifiedClaimsText, "");
    });
});

// ─── 3. translate_document input validation ──────────────────────────────────
test("draft_oa_reply: final opinion quality gate", async (t) => {
    const {
        buildArgumentDraftFromText,
        buildClaimAmendmentFromText,
        assessFinalOpinionQuality,
        parseStage0StructuredReport,
        validateStage0EvidenceAnchors,
    } = await import("./tools/draft_oa_reply");

    await t.test("flags sparse drafts and accepts dense drafts", () => {
        const argumentDraft = buildArgumentDraftFromText("D1 and D3 argument. ".repeat(220));
        const amendmentPlan = buildClaimAmendmentFromText("1. amended claim text");
        const sparse = assessFinalOpinionQuality("### 一、结论\nD1 与 D3 不能结合。", argumentDraft, amendmentPlan);
        assert.equal(sparse.shouldExpand, true);
        assert.ok(!sparse.reasons.some((reason: string) => reason.includes("shorter")));
        assert.ok(sparse.advisories.some((reason: string) => reason.includes("soft")));

        const denseText = [
            "### 一、修改概述\n修改依据、修改目的和不超范围理由。",
            "### 二、审查意见\n审查员基于 D1、D2、D3 作出创造性评价。",
            "### 三、区别技术特征\n本申请区别技术特征明确。",
            "### 四、组合动机\n组合动机和结合启示不足，事后诸葛亮风险明显。",
            "### 五、技术效果\n组合后仍得不到本申请效果。",
            "### 六、结论\n恳请审查员认可创造性并授予专利权。",
            "D1 D2 D3 对比文件 审查员 组合动机 结合启示 修改依据 修改目的 结论 授予专利权。".repeat(260),
        ].join("\n\n");
        const dense = assessFinalOpinionQuality(denseText, argumentDraft, amendmentPlan);
        assert.equal(dense.shouldExpand, false);
    });

    await t.test("rejects invalid Stage 0 JSON instead of fabricating a success report", () => {
        assert.throws(
            () => parseStage0StructuredReport("not-json", "stop", "stage0_fault_injection"),
            /non-JSON content/,
        );
    });

    await t.test("requires the OA response matrix and formal case checks", () => {
        const denseText = [
            "### 一、修改概述\n修改依据、修改目的和不超范围理由。",
            "### 二、审查意见\n审查员基于 D1、D2、D3 作出创造性评价。",
            "### 三、区别技术特征\n本申请区别技术特征明确。",
            "### 四、组合动机\n组合动机和结合启示不足。",
            "### 五、技术效果\n组合后仍得不到本申请效果。",
            "### 六、结论\n恳请审查员认可创造性并授予专利权。",
            "D1 D2 D3 对比文件 审查员 组合动机 结合启示 修改依据 修改目的 结论 授予专利权。".repeat(260),
        ].join("\n\n");
        const review = assessFinalOpinionQuality(
            denseText,
            buildArgumentDraftFromText("D1 and D3 argument. ".repeat(220)),
            buildClaimAmendmentFromText("1. amended claim text"),
            { applicationInfo: {}, formalValidation: {}, responseMatrix: [] },
        );
        assert.equal(review.shouldExpand, false, "missing upstream evidence must not trigger an unrepairable whole-document rewrite");
        assert.equal(review.revisionReasons.length, 0);
        assert.ok(review.reasons.includes("claim-rejection-evidence-response-amendment-basis matrix is missing"));
        assert.ok(review.reviewReasons.includes("claim-rejection-evidence-response-amendment-basis matrix is missing"));
        assert.ok(review.reasons.includes("current claim version is not verified"));
        assert.ok(review.reasons.includes("no-new-matter check is not verified"));
    });

    await t.test("does not accept a calculated deadline disguised as a notice-page fact", () => {
        const review = assessFinalOpinionQuality(
            "### 结论\n修改依据、修改目的、不超范围，恳请审查员授予专利权。",
            buildArgumentDraftFromText("完整争辩"),
            buildClaimAmendmentFromText("1. amended claim text"),
            {
                applicationInfo: {
                    applicationNo: { status: "verified" },
                    noticeNo: { status: "verified" },
                    replyDeadline: { value: "2026-08-01", kind: "derived", evidence: "通知书第2页", status: "verified" },
                },
                currentClaimVersion: { status: "verified" },
                responseMatrix: [{}],
                formalValidation: {
                    allRejectionPointsCovered: { status: "verified" },
                    noNewMatter: { status: "verified" },
                    replacementPages: { status: "not_applicable" },
                    amendmentComparison: { status: "not_applicable" },
                },
            },
        );
        assert.equal(review.shouldExpand, false);
        assert.ok(review.reasons.includes("reply deadline is not verified"));
        assert.ok(review.reviewReasons.includes("reply deadline is not verified"));
    });

    await t.test("verifies structured evidence against the cited indexed page and rejects wrong-page quotes", () => {
        const pageOne = "审查员认为权利要求1相对于D1不具备创造性。";
        const pageTwo = "说明书明确记载传感器在第二采样周期执行校准。";
        const source = `<§§FM_PAGE:1§§>${pageOne}<§§FM_PAGE:2§§>${pageTwo}`;
        const rawContext = `[ATTACHED DOCUMENTS SUMMARY]\nResolved files: 1\n\n[DOCUMENT 1: notice.pdf]\n${source}`;
        const documentIndex = [{
            docId: "doc_notice",
            filename: "notice.pdf",
            pages: [
                { pageNumber: 1, start: 0, end: pageOne.length },
                { pageNumber: 2, start: pageOne.length, end: source.length },
            ],
            sections: [],
        }];
        const report = {
            responseMatrix: [{
                evidence: [{ docId: "doc_notice", filename: "notice.pdf", pageNumber: 1, quote: "权利要求1相对于D1不具备创造性" }],
                specificationBasis: [{ docId: "doc_notice", filename: "notice.pdf", pageNumber: 2, quote: "第二采样周期执行校准" }],
            }],
        };
        const valid = validateStage0EvidenceAnchors(report, documentIndex, rawContext);
        assert.equal(valid.status, "verified");
        assert.equal(valid.verifiedAnchorCount, 2);

        report.responseMatrix[0]!.evidence[0]!.pageNumber = 2;
        const invalid = validateStage0EvidenceAnchors(report, documentIndex, rawContext);
        assert.equal(invalid.status, "needs_review");
        assert.ok(invalid.errors.some((error) => error.code === "EVIDENCE_QUOTE_NOT_FOUND"));
    });
});

test("translate_document: input validation", async (t) => {
    const { translate_document } = await import("./tools");

    await t.test("returns error when threadId is missing", async () => {
        const result = await translate_document.execute({ __threadId: undefined });
        assert.ok(result.error, "Should return error when threadId is missing");
        assert.ok(result.error.includes("threadId"), "Error should mention threadId");
    });
});

test("terminology preflight scans the tail of a source larger than the former limits", async () => {
    const originalFetch = globalThis.fetch;
    const originalModel = process.env.LEGAL_MODEL_EXTRACTION;
    process.env.LEGAL_MODEL_EXTRACTION = "test-extraction-model";
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body || "");
        const content = body.includes("TAILTERM")
            ? JSON.stringify({ terms: [{
                sourceLanguage: "en",
                targetLanguage: "zh",
                sourceTerm: "TAILTERM",
                targetTerm: "尾部术语",
                terms: { en: "TAILTERM", zh: "尾部术语" },
                domain: "计算机通信",
                confidence: 0.99,
                frequency: 1,
                context: "TAILTERM",
                reason: "tail marker",
            }] })
            : JSON.stringify({ terms: [] });
        return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    }) as typeof fetch;
    try {
        const { extractTerminologyFromSource } = await import("./tasks/terminology-extraction");
        const sourceText = `${"ordinary patent content ".repeat(5_000)}\nTAILTERM`;
        const result = await extractTerminologyFromSource({ sourceText, sourceLanguage: "en", targetLanguage: "zh", maxTerms: 50 });
        assert.equal(result.scannedCharacters, sourceText.length);
        assert.ok(result.chunkCount > 1);
        assert.ok(result.terms.some(term =>
            term.sourceTerm === "TAILTERM" &&
            term.targetTerm === "尾部术语" &&
            term.domain === "计算机通信"
        ));
    } finally {
        globalThis.fetch = originalFetch;
        if (originalModel === undefined) delete process.env.LEGAL_MODEL_EXTRACTION;
        else process.env.LEGAL_MODEL_EXTRACTION = originalModel;
    }
});

test("translation QA: reviews persisted segments and records a verifiable status", async () => {
    const originalFetch = globalThis.fetch;
    const originalReviewModel = process.env.LEGAL_MODEL_REVIEW;
    process.env.LEGAL_MODEL_REVIEW = "test-review-model";
    const { triggerTranslationQA } = await import("./tasks/translation-qa");
    const { globalVFS } = await import("./tools/draft_oa_reply");
    const { createBus, destroyBus } = await import("./stream/agent-bus");
    const threadId = "test_translation_qa_status";
    createBus(threadId);
    globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes("/chat/completions")) {
            return new Response(JSON.stringify({
                choices: [{ message: { content: '{"issues":[],"fixes":[]}' }, finish_reason: "stop" }],
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    try {
        await globalVFS.runWithThread(threadId, async () => {
            globalVFS.write("segments.json", JSON.stringify([
                { id: "seg_0001", order: 0, source: "一种信号处理装置" },
            ]));
            globalVFS.write("draft_segments.json", JSON.stringify({
                seg_0001: { target: "A signal processing apparatus", status: "translated" },
            }));
            globalVFS.write("draft.txt", "A signal processing apparatus");
            await triggerTranslationQA(threadId, "en");
            const reviewed = JSON.parse(globalVFS.read("draft_segments.json") || "{}");
            assert.strictEqual(reviewed.__qaStatus?.status, "complete");
            assert.strictEqual(reviewed.__qaStatus?.reviewedSegments, 1);
            assert.strictEqual(reviewed.seg_0001?.status, "reviewed");
        });
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LEGAL_MODEL_REVIEW = originalReviewModel;
        destroyBus(threadId);
    }
});

// ─── 4. AgentBus event emission ──────────────────────────────────────────────
test("translation document source fetching does not downgrade exact parse mode", async (t) => {
    const { fetchSourcesFromDocuments } = await import("./stream/legal-stream");
    const originalFetch = (globalThis as any).fetch;

    t.after(() => {
        (globalThis as any).fetch = originalFetch;
    });

    await t.test("blocks exact-to-default fallback for translation", async () => {
        const urls: string[] = [];
        (globalThis as any).fetch = async (url: unknown) => {
            urls.push(String(url));
            return {
                ok: false,
                status: 202,
                json: async () => ({})
            };
        };

        const sources = await fetchSourcesFromDocuments({
            classifiedIntent: "translation",
            attachmentDocIds: ["doc_exact"],
            documentParseMode: "exact",
            translationSourceParseModeByDocId: { doc_exact: "exact" }
        } as any);

        assert.deepStrictEqual(sources, []);
        assert.strictEqual(urls.length, 1);
        assert.ok(urls[0]?.includes("parseMode=exact"));
    });

    await t.test("forces the fast content path outside translation", async () => {
        const urls: string[] = [];
        (globalThis as any).fetch = async (url: unknown) => {
            urls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    filename: "fallback.pdf",
                    text: "fallback text",
                    sourceParseMode: "default"
                })
            };
        };

        const sources = await fetchSourcesFromDocuments({
            classifiedIntent: "patent_oa_strategy",
            attachmentDocIds: ["doc_any"],
            documentParseMode: "exact"
        } as any);

        assert.strictEqual(urls.length, 1);
        assert.ok(urls[0]?.includes("parseMode=default"));
        assert.strictEqual(sources[0]?.text, "fallback text");
        assert.strictEqual(sources[0]?.parseMode, "default");
    });

    await t.test("waits for the exact layout hand-off before translating", async () => {
        const urls: string[] = [];
        (globalThis as any).fetch = async (url: unknown) => {
            urls.push(String(url));
            const base = {
                filename: "layout.pdf",
                text: "source text",
                sourceParseMode: "exact",
                extractionAudit: { layoutOcrRequestCount: 1 },
            };
            return {
                ok: true,
                status: 200,
                json: async () => urls.length === 1
                    ? base
                    : {
                        ...base,
                        layout: {
                            version: 1,
                            docId: "doc_layout",
                            filename: "layout.pdf",
                            source: "gemini_layout",
                            pages: [{ pageNumber: 1, width: 1000, height: 1000, blocks: [] }],
                        },
                    },
            };
        };

        const sources = await fetchSourcesFromDocuments({
            classifiedIntent: "translation",
            attachmentDocIds: ["doc_layout"],
            documentParseMode: "exact",
            translationSourceParseModeByDocId: { doc_layout: "exact" },
        } as any);

        assert.strictEqual(urls.length, 2);
        assert.strictEqual(sources[0]?.layout?.pages.length, 1);
    });
});

test("AgentBus: event emission", async (t) => {
    const { createBus, getBus } = await import("./stream/agent-bus");

    const threadId = `test-thread-${Date.now()}`;
    const bus = createBus(threadId);

    await t.test("getBus returns the created bus", () => {
        const retrieved = getBus(threadId);
        assert.strictEqual(retrieved, bus);
    });

    await t.test("emit_vfs fires event with correct type", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "vfs_update");
            assert.strictEqual(evt.data.path, "test.txt");
            assert.strictEqual(evt.data.content, "hello");
            (done as any)();
        });
        bus.emit_vfs("test.txt", "hello");
    });

    await t.test("emit_canvas_intent fires event with correct intent", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "canvas_intent");
            assert.strictEqual(evt.data.intent, "translation");
            (done as any)();
        });
        bus.emit_canvas_intent("translation");
    });

    await t.test("emit_reply_chunk fires event with text", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "reply_chunk");
            assert.strictEqual(evt.data.text, "chunk text");
            (done as any)();
        });
        bus.emit_reply_chunk("chunk text");
    });

    await t.test("emit_oa_options fires structured strategy event", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "oa_options");
            assert.strictEqual(evt.data.question, "请选择策略");
            assert.strictEqual(evt.data.options[0].id, "argue");
            (done as any)();
        });
        bus.emit_oa_options({
            question: "请选择策略",
            options: [{ id: "argue", label: "纯争辩", description: "先争辩。", risk: "可能不稳。", prompt: "采用纯争辩。" }]
        });
    });

    await t.test("emit_canvas_paragraph_revision fires a reviewable diff", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "canvas_paragraph_revision");
            assert.strictEqual(evt.data.revisedText, "修改后的段落");
            assert.strictEqual(evt.data.rationale, "表达更严谨。");
            assert.strictEqual(evt.data.context.documentId, "translations/patent/draft.txt");
            assert.strictEqual(evt.data.context.paragraphIndex, 4);
            (done as any)();
        });
        bus.emit_canvas_paragraph_revision({
            revisedText: "修改后的段落",
            rationale: "表达更严谨。",
            context: {
                mode: "translation",
                documentId: "translations/patent/draft.txt",
                documentTitle: "专利译文",
                paragraphIndex: 4,
                paragraphText: "原译文",
            },
        });
    });

    await t.test("emit_canvas_artifact_chunk targets one stable canvas artifact", (_, done) => {
        bus.once("event", (evt: any) => {
            assert.strictEqual(evt.type, "canvas_artifact_chunk");
            assert.strictEqual(evt.data.artifactId, "oa_opinion");
            assert.strictEqual(evt.data.text, "第一段");
            assert.strictEqual(evt.data.reset, true);
            (done as any)();
        });
        bus.emit_canvas_artifact_chunk({
            artifactId: "oa_opinion",
            title: "意见陈述书",
            kind: "oa_opinion",
            text: "第一段",
            reset: true,
        });
    });
});

test("propose_oa_strategies emits live cards and replay marker", async () => {
    const { createBus, destroyBus } = await import("./stream/agent-bus");
    const { propose_oa_strategies } = await import("./tools/propose_oa_strategies");

    const threadId = `test-oa-options-${Date.now()}`;
    const bus = createBus(threadId);
    const events: any[] = [];
    bus.on("event", (evt: any) => events.push(evt));

    try {
        const result = await propose_oa_strategies.execute({
            __threadId: threadId,
            question: "请选择本次 OA 答复策略。",
            options: [
                {
                    id: "pure_argument",
                    label: "纯争辩",
                    description: "围绕区别特征和对比文件公开内容作正式争辩。",
                    risk: "如果审查员坚持组合动机，授权节奏可能较慢。",
                    prompt: "采用纯争辩策略，不修改权利要求。"
                },
                {
                    id: "amend_and_argue",
                    label: "缩限修改+争辩",
                    description: "加入说明书有依据的限定，同时保留创造性争辩。",
                    risk: "保护范围会有一定收窄。",
                    prompt: "采用缩限修改并配合创造性争辩。"
                }
            ]
        });

        assert.strictEqual(result.status, "options_proposed");
        const optionsEvent = events.find((evt) => evt.type === "oa_options");
        assert.ok(optionsEvent, "structured oa_options event should be emitted");
        assert.strictEqual(optionsEvent.data.options.length, 2);
        const replayEvent = events.find((evt) => evt.type === "reply_chunk");
        assert.ok(replayEvent, "hidden replay reply_chunk should be emitted");
        assert.ok(replayEvent.data.text.includes("```json:oa_options"));
    } finally {
        destroyBus(threadId);
    }
});

// ─── 5. prompts.ts: injectContext / buildUnifiedAgentPrompt ──────────────────
test("prompts.ts: buildUnifiedAgentPrompt", async (t) => {
    const {
        buildUnifiedAgentPrompt,
        buildOATextArgumentQualityInstructions,
        buildOATextOpinionDraftPrompt,
        buildOATextClaimAmendmentPrompt,
        buildOATextFinalQualityInstructions,
        buildDocumentVisionOcrPrompt,
        buildDocumentOcrPrompt,
        buildDocumentLayoutOcrPrompt,
        buildDocumentCatalogExtractionPrompt,
        buildLegalIntentClassifierPrompt,
        buildInlineTranslationSourceExtractionPrompt,
        buildMissingTranslationSourceReplyPrompt,
        buildTranslationCompletionReplyPrompt,
        buildTranslationSystemPrompt,
    } = await import("./prompts");

    await t.test("returns non-empty string", () => {
        const prompt = buildUnifiedAgentPrompt();
        assert.ok(typeof prompt === "string" && prompt.length > 100);
    });

    await t.test("injects orgId into prompt when provided", () => {
        const prompt = buildUnifiedAgentPrompt({ orgId: "org_test_123" });
        assert.ok(prompt.includes("org_test_123"), "orgId should appear in prompt");
    });

    await t.test("injects userPreferences when provided", () => {
        const prompt = buildUnifiedAgentPrompt({ userPreferences: "Always use formal Chinese" });
        assert.ok(prompt.includes("Always use formal Chinese"));
    });

    await t.test("injects customTerminology when provided", () => {
        const prompt = buildUnifiedAgentPrompt({ customTerminology: "专利 -> Patent" });
        assert.ok(prompt.includes("专利 -> Patent"));
    });

    await t.test("no injection when context fields are blank", () => {
        const base = buildUnifiedAgentPrompt();
        const withEmpty = buildUnifiedAgentPrompt({ userPreferences: "  ", customTerminology: "" });
        // Both should produce the same output — blank fields are not injected
        assert.strictEqual(base, withEmpty);
    });

    await t.test("contains translate_document tool description", () => {
        const prompt = buildUnifiedAgentPrompt();
        assert.ok(prompt.includes("translate_document"), "Prompt must describe translate_document tool");
    });

    await t.test("contains write_canvas_artifacts tool guidance", () => {
        const prompt = buildUnifiedAgentPrompt();
        assert.ok(prompt.includes("write_canvas_artifacts"), "Prompt must describe structured canvas writer");
    });

    await t.test("contains staged OA drafting tool guidance", () => {
        const prompt = buildUnifiedAgentPrompt();
        assert.ok(prompt.includes("draft_oa_reply"), "Prompt must describe staged OA drafting");
        assert.ok(prompt.includes("formal OA replies"), "Prompt must mention OA formal drafting");
    });

    await t.test("injects current OA routing decisions", () => {
        const strategyPrompt = buildUnifiedAgentPrompt({ classifiedIntent: "patent_oa_strategy", attachmentDocIds: ["doc_1"] });
        assert.ok(strategyPrompt.includes("[ROUTING DECISION]"));
        assert.ok(strategyPrompt.includes("propose_oa_strategies"));

        const draftPrompt = buildUnifiedAgentPrompt({ classifiedIntent: "patent_oa_draft", attachmentDocIds: ["doc_1"] });
        assert.ok(draftPrompt.includes("[ROUTING DECISION]"));
        assert.ok(draftPrompt.includes("draft_oa_reply"));
    });

    await t.test("separates ordinary chat from explicit non-OA Canvas drafting", () => {
        const chatPrompt = buildUnifiedAgentPrompt({ classifiedIntent: "other" });
        assert.ok(chatPrompt.includes("read-only ordinary chat"));
        assert.ok(chatPrompt.includes("bare acknowledgement or approval"));

        const draftingPrompt = buildUnifiedAgentPrompt({ classifiedIntent: "document_drafting" });
        assert.ok(draftingPrompt.includes("explicit non-OA document delivery request"));
        assert.ok(draftingPrompt.includes("write_canvas_artifacts"));
    });

    await t.test("injects a selected canvas paragraph without forcing revision", () => {
        const prompt = buildUnifiedAgentPrompt({
            canvasParagraphContext: {
                mode: "oa",
                documentTitle: "意见陈述书",
                paragraphText: "本申请具备创造性。",
            },
        });
        assert.ok(prompt.includes("[SELECTED CANVAS PARAGRAPH]"));
        assert.ok(prompt.includes("本申请具备创造性"));
        assert.ok(prompt.includes("Only rewrite the paragraph when the user actually asks for an edit"));
    });

    await t.test("translation prompt expands ja/ko target language names", () => {
        assert.ok(buildTranslationSystemPrompt("ja").includes("Japanese"));
        assert.ok(buildTranslationSystemPrompt("ko").includes("Korean"));
        assert.ok(buildTranslationSystemPrompt("zh").includes("Chinese"));
        assert.ok(buildTranslationSystemPrompt("en").includes("English"));
    });

    await t.test("missing translation source prompt asks for input without reporting an internal error", () => {
        const prompt = buildMissingTranslationSourceReplyPrompt();
        assert.ok(prompt.includes("upload or paste"));
        assert.ok(prompt.includes("1-2 sentences"));
        assert.equal(prompt.includes("throw"), false);
    });

    await t.test("translation prompt preserves document hierarchy and meaningful annotations", () => {
        const prompt = buildTranslationSystemPrompt("zh");
        assert.ok(prompt.includes("same level"));
        assert.ok(prompt.includes("body text remains body text"));
        assert.ok(prompt.includes("Never merge, split, promote, or demote segments"));
        assert.ok(prompt.includes("corner annotations"));
        assert.ok(prompt.includes("reference numerals"));
        assert.ok(prompt.includes("visually wrapped body sentence"));
    });

    await t.test("translation completion prompt requires report-grounded substance", () => {
        const prompt = buildTranslationCompletionReplyPrompt();
        assert.ok(prompt.includes("concrete themes or sections"));
        assert.ok(prompt.includes("OCR Markdown"));
        assert.ok(prompt.includes("filename is only a weak hint"));
        assert.ok(prompt.includes("workflow or status words"));
        assert.ok(prompt.includes("Translation, Report"));
        assert.ok(prompt.includes("boilerplate alone"));
        assert.ok(prompt.includes("never the translation target language"));
    });

    await t.test("intent prompt makes one latest-request-first decision", () => {
        const primary = buildLegalIntentClassifierPrompt();
        assert.ok(primary.includes("Make one decision from [Latest User Request]"));
        assert.ok(primary.includes("never to override a clear new request"));
        assert.ok(primary.includes("an explicit patent OA analysis or drafting request remains an OA route"));
        assert.ok(primary.includes("A direct request to translate"));
        assert.ok(primary.includes("stale OA state"));
        assert.ok(primary.includes("Inherit an older route only when the latest request is elliptical"));
        assert.ok(primary.includes("请你帮我翻译一下这个文件"));
        assert.ok(primary.includes("targetLanguage=null"));
        assert.ok(primary.includes("actual extracted source"));
        assert.equal(primary.includes("isTranslation"), false);
    });

    await t.test("translation source prompt never guesses an omitted target language", () => {
        const prompt = buildInlineTranslationSourceExtractionPrompt();
        assert.ok(prompt.includes("Never guess targetLanguage"));
        assert.ok(prompt.includes("请你帮我翻译一下这个文件"));
        assert.ok(prompt.includes("targetLanguage must be null"));
    });

    await t.test("vision OCR prompt forbids transport wrappers and preserves logical list items", () => {
        const prompt = buildDocumentVisionOcrPrompt(2, 4);
        assert.ok(prompt.includes("same logical paragraph or the same list item"));
        assert.ok(prompt.includes("Extract Body Text"));
        assert.ok(prompt.includes("first line must be real document content"));
        assert.ok(prompt.includes("page 2 of 4"));
    });

    await t.test("primary OCR prompt preserves resumes and numbered section boundaries", () => {
        const prompt = buildDocumentOcrPrompt();
        assert.ok(prompt.includes("person's name, role, phone, email"));
        assert.ok(prompt.includes("Never append a new numbered heading"));
        assert.ok(prompt.includes("real visual headings use #/##"));
        assert.ok(prompt.includes("Omit running headers and footers"));
        assert.ok(prompt.includes("superscripts, subscripts"));
        assert.ok(prompt.includes("visible hierarchy exactly"));
        assert.ok(prompt.includes("physical line wrap"));
    });

    await t.test("layout OCR prompt keeps tables, headers, footers, and figure labels translatable", () => {
        const prompt = buildDocumentLayoutOcrPrompt();
        assert.ok(prompt.includes("one kind=table block per visible cell"));
        assert.ok(prompt.includes("tableCell.tableId"));
        assert.ok(prompt.includes("Set translate=true for meaningful natural-language text"));
        assert.ok(prompt.includes("separate figure_text block for every natural-language label"));
        assert.ok(prompt.includes("physical axis-aligned rectangle occupied by the visible glyphs"));
        assert.ok(prompt.includes("never leave Chinese or other translatable text only baked into the figure image"));
        assert.ok(prompt.includes("renderer can normalize the complete drawing"));
        assert.ok(prompt.includes("not one block per printed line"));
        assert.ok(prompt.includes("until the next paragraph marker"));
        assert.ok(prompt.includes("one compact kind=formula block"));
        assert.ok(prompt.includes("never emit one block per matrix cell"));
        assert.equal(prompt.includes("Use translate=false for figures, barcodes, formulas, running headers/footers"), false);
    });

    await t.test("Stage 0 prompt keeps checklist user-facing", async () => {
        const { buildOALegalReasoningExtractionPrompt } = await import("./prompts");
        const prompt = buildOALegalReasoningExtractionPrompt();
        assert.ok(prompt.includes("Stage 0 法律推理提取引擎"));
        assert.ok(prompt.includes("已核对原文证据读取方式和事实依据"));
        assert.equal(prompt.includes("geminiFileRefs"), false);
        assert.ok(prompt.includes("4."));
    });

    await t.test("catalog extraction includes complete patent identity fields", () => {
        const prompt = buildDocumentCatalogExtractionPrompt();
        assert.ok(prompt.includes('"inventor"'));
        assert.ok(prompt.includes('"patentAgency"'));
        assert.ok(prompt.includes('"patentAgent"'));
        assert.ok(prompt.includes("包含年份的完整申请日"));
    });

    await t.test("text-stage OA prompts treat Stage 0 as navigation and original evidence as source", () => {
        const opinionPrompt = buildOATextOpinionDraftPrompt();
        const amendmentPrompt = buildOATextClaimAmendmentPrompt();
        const prompts = [opinionPrompt, amendmentPrompt];
        assert.ok(prompts.every((prompt) => prompt.includes("originalEvidenceContext")));
        assert.ok(opinionPrompt.includes("Stage 0 是证据地图和推理导航"));
        assert.ok(opinionPrompt.includes("不会因为缺少案件元数据而反复整篇重写"));
        assert.ok(amendmentPrompt.includes("不要只根据摘要改写权利要求"));
    });
    await t.test("OA quality prompts keep drafting depth but treat 6000 characters as guidance", () => {
        const argumentQuality = buildOATextArgumentQualityInstructions();
        const finalQuality = buildOATextFinalQualityInstructions();
        assert.ok(argumentQuality.includes("D1/D2/D3"));
        assert.ok(finalQuality.includes("6000 个中文字符仅是"));
        assert.ok(finalQuality.includes("不是通过门槛"));
    });
});

test("Unified Agent tools keep ordinary chat read-only", async () => {
    const { selectUnifiedAgentTools } = await import("./stream/legal-stream");
    const chatToolNames = selectUnifiedAgentTools("other").map(tool => tool.name);
    const draftingToolNames = selectUnifiedAgentTools("document_drafting").map(tool => tool.name);

    assert.ok(chatToolNames.includes("read_file"));
    assert.ok(!chatToolNames.includes("write_file"));
    assert.ok(!chatToolNames.includes("write_canvas_artifacts"));
    assert.ok(!chatToolNames.includes("translate_document"));
    assert.ok(draftingToolNames.includes("write_canvas_artifacts"));
    assert.ok(!draftingToolNames.includes("translate_document"));
    assert.ok(!draftingToolNames.includes("draft_oa_reply"));
});

test("Intent classifier: model success + fail-closed unavailable path", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        globalThis.fetch = (async (url: any) => {
            assert.ok(String(url).endsWith("/chat/completions") || String(url).endsWith("/v1/chat/completions"));
            return new Response(
                JSON.stringify({
                    id: "resp_1",
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: '{"intent":"translation","isTranslation":true,"confidence":0.93,"targetLanguage":"English","sourceScope":"attached_files"}'
                            },
                            finish_reason: "stop"
                        }
                    ]
                }),
                { status: 200 }
            );
        }) as any;

        const result = await classifyLegalIntent("请把附件翻译成英文");
        assert.strictEqual(result.intent, "translation");
        assert.ok(result.confidence >= 0.5);
        assert.strictEqual(result.sourceScope, "attached_files");
        assert.strictEqual(result.targetLanguage, "en");

        globalThis.fetch = (async () => {
            throw new Error("timeout");
        }) as any;

        const fallbackResult = await classifyLegalIntent("请翻译附件");
        assert.strictEqual(fallbackResult.intent, "other");
        assert.strictEqual(fallbackResult.confidence, 0.5);
        assert.strictEqual(fallbackResult.sourceScope, "none");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Intent classifier: one pass classifies pasted-text translation", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        let callCount = 0;
        globalThis.fetch = (async () => {
            callCount += 1;
            return new Response(
                JSON.stringify({
                    id: `resp_${callCount}`,
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: '{"intent":"translation","confidence":0.9,"targetLanguage":"Chinese","sourceScope":"inline_text"}'
                            },
                            finish_reason: "stop"
                        }
                    ]
                }),
                { status: 200 }
            );
        }) as any;

        const result = await classifyLegalIntent(
            "Please translate the following paragraph into Chinese: This Agreement is governed by Singapore law."
        );

        assert.strictEqual(callCount, 1);
        assert.strictEqual(result.intent, "translation");
        assert.strictEqual(result.sourceScope, "inline_text");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Intent classifier: one pass resolves a stateful OA follow-up", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        let callCount = 0;
        globalThis.fetch = (async () => {
            callCount += 1;
            const content = '{"intent":"patent_oa_draft","confidence":0.94,"targetLanguage":null,"sourceScope":"none"}';
            return new Response(JSON.stringify({
                id: `resp_stateful_${callCount}`,
                choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
            }), { status: 200 });
        }) as any;

        const result = await classifyLegalIntent([
            "[Session Workflow State]",
            '{"activeIntent":"patent_oa_strategy","lastIntent":"patent_oa_strategy"}',
            "[Recent Conversation Context]",
            "Assistant: 建议采用争辩并做窄幅修改。",
            "[Latest User Request]",
            "就按这个继续",
        ].join("\n"));

        assert.strictEqual(callCount, 1);
        assert.strictEqual(result.intent, "patent_oa_draft");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Intent classifier: explicit OA request cannot be overridden by stale translation state", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        let callCount = 0;
        globalThis.fetch = (async (_url: any, init?: RequestInit) => {
            callCount += 1;
            const body = JSON.parse(String(init?.body || "{}"));
            assert.strictEqual(body.messages.length, 2);
            assert.ok(body.messages[0]?.content.includes("Make one decision from [Latest User Request]"));
            assert.ok(body.messages[1]?.content.includes("请分析附件的审查意见通知书"));
            assert.strictEqual(
                body.response_format?.json_schema?.schema?.properties?.isTranslation,
                undefined,
            );
            return new Response(JSON.stringify({
                id: "resp_explicit_oa_after_translation",
                choices: [{
                    message: {
                        role: "assistant",
                        content: '{"intent":"patent_oa_strategy","isTranslation":true,"confidence":0.99,"targetLanguage":null,"sourceScope":"none"}',
                    },
                    finish_reason: "stop",
                }],
            }), { status: 200 });
        }) as any;

        const result = await classifyLegalIntent([
            "[Latest User Request]",
            "请分析附件的审查意见通知书，提取核心驳回意见，并起草答复策略。",
            "[Current Attached Documents]",
            "- 审查意见通知书.pdf (doc_oa)",
            "[Session Workflow State]",
            '{"activeIntent":"translation","lastIntent":"translation","canvasIntent":"translation"}',
            "[Recent Conversation Context]",
            "Assistant: 译文已经生成。",
        ].join("\n"));

        assert.strictEqual(callCount, 1);
        assert.strictEqual(result.intent, "patent_oa_strategy");
        assert.strictEqual("isTranslation" in result, false);
        assert.strictEqual(result.sourceScope, "none");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Intent classifier: word meaning question with prior attachment stays non-translation", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        globalThis.fetch = (async () => {
            return new Response(
                JSON.stringify({
                    id: "resp_word_meaning",
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: '{"intent":"other","isTranslation":false,"confidence":0.96,"targetLanguage":null,"sourceScope":"none"}'
                            },
                            finish_reason: "stop"
                        }
                    ]
                }),
                { status: 200 }
            );
        }) as any;

        const result = await classifyLegalIntent(
            "Latest user request:\nmentor是什么意思\n\nPreviously available documents (1):\n1. 审查意见通知书.pdf"
        );

        assert.strictEqual(result.intent, "other");
        assert.strictEqual(result.sourceScope, "none");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Intent classifier: Patent OA, document drafting, and canvas paragraph intents pass through", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        const responses = [
            '{"intent":"patent_oa_strategy","isTranslation":false,"confidence":0.97,"targetLanguage":null,"sourceScope":"none"}',
            '{"intent":"patent_oa_draft","isTranslation":false,"confidence":0.95,"targetLanguage":null,"sourceScope":"none"}',
            '{"intent":"document_drafting","isTranslation":false,"confidence":0.96,"targetLanguage":null,"sourceScope":"none"}',
            '{"intent":"canvas_paragraph_revision","isTranslation":false,"confidence":0.98,"targetLanguage":null,"sourceScope":"none"}',
        ];
        let callCount = 0;
        globalThis.fetch = (async () => {
            const content = responses[callCount++] || responses[responses.length - 1];
            return new Response(
                JSON.stringify({
                    id: `resp_oa_${callCount}`,
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content
                            },
                            finish_reason: "stop"
                        }
                    ]
                }),
                { status: 200 }
            );
        }) as any;

        const strategy = await classifyLegalIntent(
            "Latest user request:\n请分析这份专利 OA 审查意见通知书，先给我可选的答复策略卡片，不要直接生成正式答复文件。\n\nCurrent attached documents (1):\n1. 审查意见通知书.pdf"
        );
        assert.strictEqual(strategy.intent, "patent_oa_strategy");
        assert.strictEqual(strategy.sourceScope, "none");

        const draft = await classifyLegalIntent(
            "Latest user request:\n给我生成答复文件\n\nPreviously available documents (1):\n1. 审查意见通知书.pdf"
        );
        assert.strictEqual(draft.intent, "patent_oa_draft");
        assert.strictEqual(draft.sourceScope, "none");

        const documentDraft = await classifyLegalIntent(
            "Latest user request:\n请根据现有材料起草一份风险评估法律意见书，并放到画布里。"
        );
        assert.strictEqual(documentDraft.intent, "document_drafting");
        assert.strictEqual(documentDraft.sourceScope, "none");

        const paragraphRevision = await classifyLegalIntent(
            "Latest user request:\n是的，按这个更新。\n\n[Canvas paragraph revision context]\n{\"mode\":\"oa\",\"paragraphText\":\"本申请具备创造性。\"}"
        );
        assert.strictEqual(paragraphRevision.intent, "canvas_paragraph_revision");
        assert.strictEqual(paragraphRevision.sourceScope, "none");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("Gemini native stream routing avoids unsigned tool history", async () => {
    const { prepareMessagesForLiteLLM, shouldUseGeminiNativeStream } = await import("./llm/client");

    const refs = [{ uri: "https://example.test/file", mimeType: "application/pdf" }];
    assert.strictEqual(
        shouldUseGeminiNativeStream("gemini/gemini-3.1-pro-preview", [{ role: "user", content: "read file" }], refs),
        true
    );

    assert.strictEqual(
        shouldUseGeminiNativeStream("gemini/gemini-3.1-pro-preview", [
            { role: "user", content: "read file" },
            {
                role: "assistant",
                content: null,
                tool_calls: [{
                    id: "call_1",
                    type: "function",
                    function: { name: "translate_document", arguments: "{}" }
                }]
            },
            { role: "tool", tool_call_id: "call_1", name: "translate_document", content: "{\"status\":\"translated\"}" }
        ], refs),
        false
    );

    assert.strictEqual(
        shouldUseGeminiNativeStream("gemini/gemini-3.1-pro-preview", [
            { role: "user", content: "read file" },
            {
                role: "assistant",
                content: null,
                tool_calls: [{
                    id: "call_1",
                    type: "function",
                    function: { name: "translate_document", arguments: "{}" },
                    thoughtSignature: "signed"
                }]
            },
            { role: "tool", tool_call_id: "call_1", name: "translate_document", content: "{\"status\":\"translated\"}" }
        ], refs),
        true
    );

    const messages = prepareMessagesForLiteLLM([
        { role: "system", content: "You are FlowMind" },
        { role: "user", content: "full document text", cache_control: { type: "ephemeral" } },
    ]);
    assert.deepStrictEqual(messages[1], { role: "user", content: "full document text" });
});

test("LLM client logs the raw HTTP status and marks forbidden failures non-retryable", async () => {
    const { chatCompletion, LLMProviderError } = await import("./llm/client");
    const originalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    const logs: string[] = [];
    globalThis.fetch = (async () => new Response("forbidden", { status: 403 })) as any;
    console.error = (...args: any[]) => logs.push(args.map(String).join(" "));
    try {
        await assert.rejects(
            () => chatCompletion("test-provider-model", [{ role: "user", content: "hello" }]),
            (error: any) => {
                assert.ok(error instanceof LLMProviderError);
                assert.equal(error.statusCode, 403);
                assert.equal(error.retryable, false);
                assert.equal(error.code, "LLM_PROVIDER_HTTP_ERROR");
                return true;
            },
        );
        assert.ok(logs.some(line => line.includes("status=403")));
        assert.ok(logs.some(line => line.includes("retryable=false")));

        globalThis.fetch = (async () => new Response("quota rate limit", { status: 429 })) as any;
        await assert.rejects(
            () => chatCompletion("test-provider-model", [{ role: "user", content: "hello" }]),
            (error: any) => {
                assert.ok(error instanceof LLMProviderError);
                assert.equal(error.statusCode, 429);
                assert.equal(error.retryable, true);
                assert.equal(error.code, "LLM_PROVIDER_RATE_LIMITED");
                return true;
            },
        );
    } finally {
        globalThis.fetch = originalFetch;
        console.error = originalConsoleError;
    }
});

test("LLM client preserves provider token usage and response cost metadata", async () => {
    const { chatCompletion } = await import("./llm/client");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
        id: "response_1",
        model: "resolved-model",
        usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    }), {
        status: 200,
        headers: { "x-litellm-response-cost": "0.0123" },
    })) as any;
    try {
        const response = await chatCompletion("requested-model", [{ role: "user", content: "hello" }]);
        assert.equal(response.usage?.total_tokens, 46);
        assert.equal(response._flowmind?.resolvedModel, "resolved-model");
        assert.equal(response._flowmind?.responseCost, 0.0123);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("Intent classifier: one pass rejects a completed-translation acknowledgement", async () => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    const { classifyLegalIntent } = await import("./planning/intent-classifier");

    try {
        let callCount = 0;
        globalThis.fetch = (async () => {
            callCount += 1;
            const content = '{"intent":"other","confidence":0.98,"targetLanguage":null,"sourceScope":"none"}';
            return new Response(JSON.stringify({
                id: `resp_completed_translation_${callCount}`,
                choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
            }), { status: 200 });
        }) as any;

        const result = await classifyLegalIntent([
            "[Session Workflow State]",
            '{"activeIntent":"translation","lastIntent":"translation","canvasIntent":"translation","artifacts":[{"id":"patent","kind":"translation","status":"complete","contentChars":12000}]}',
            "[Recent Conversation Context]",
            "Assistant: 这次翻译流程已经完成，耗时取决于 OCR 和逐段翻译。",
            "[Latest User Request]",
            "可以",
            "[Previously Available Documents]",
            "- 电池专利.pdf (doc_patent)",
        ].join("\n"));

        assert.strictEqual(callCount, 1);
        assert.strictEqual(result.intent, "other");
        assert.strictEqual(result.sourceScope, "none");
    } finally {
        globalThis.fetch = originalFetch;
        process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
        process.env.LITELLM_MASTER_KEY = originalKey;
    }
});

test("LLM client keeps DeepSeek JSON mode and can disable thinking for deterministic translation", async () => {
    const { chatCompletion } = await import("./llm/client");
    const originalFetch = globalThis.fetch;
    const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
    let requestBody: any;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body || "{}"));
        return new Response(JSON.stringify({
            id: "response_translation",
            model: "deepseek-v4-flash",
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
            choices: [{
                message: { role: "assistant", content: "{\"translations\":{\"seg_1\":\"译文\"}}" },
                finish_reason: "stop",
            }],
        }), { status: 200 });
    }) as any;
    try {
        await chatCompletion(
            "ds-v4-flash",
            [{ role: "user", content: "translate" }],
            undefined,
            1024,
            0,
            {
                responseFormat: { type: "json_object" },
                thinking: "disabled",
            },
        );
        assert.deepEqual(requestBody.response_format, { type: "json_object" });
        assert.deepEqual(requestBody.thinking, { type: "disabled" });
        assert.equal(requestBody.model, "deepseek-v4-flash");
    } finally {
        globalThis.fetch = originalFetch;
        if (originalDeepseekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
        else process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
    }
});

test("LLM client adapts JSON schema calls for DeepSeek V4 structured classifiers", async () => {
    const { chatCompletion } = await import("./llm/client");
    const originalFetch = globalThis.fetch;
    const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
    let requestBody: any;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body || "{}"));
        return new Response(JSON.stringify({
            id: "response_classifier",
            model: "deepseek-v4-flash",
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
            choices: [{
                message: {
                    role: "assistant",
                    content: "{\"intent\":\"translation\",\"isTranslation\":true}",
                },
                finish_reason: "stop",
            }],
        }), { status: 200 });
    }) as any;
    try {
        await chatCompletion(
            "ds-v4-flash",
            [{ role: "user", content: "classify" }],
            undefined,
            1024,
            0,
            {
                responseFormat: {
                    type: "json_schema",
                    json_schema: {
                        name: "intent",
                        schema: { type: "object" },
                    },
                },
            },
        );
        assert.deepEqual(requestBody.response_format, { type: "json_object" });
        assert.deepEqual(requestBody.thinking, { type: "disabled" });
        assert.equal(requestBody.model, "deepseek-v4-flash");
    } finally {
        globalThis.fetch = originalFetch;
        if (originalDeepseekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
        else process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
    }
});

test("LLM client rejects direct DeepSeek calls when the API key is missing", async () => {
    const { chatCompletion } = await import("./llm/client");
    const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    try {
        await assert.rejects(
            chatCompletion("ds-v4-flash", [{ role: "user", content: "classify" }]),
            /DEEPSEEK_API_KEY is required for direct DeepSeek model ds-v4-flash/,
        );
    } finally {
        if (originalDeepseekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
        else process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
    }
});

test("draft_oa_reply: Situation B and duplicate claims tab test", async (t) => {
    const {
        buildClaimAmendmentFromText,
        estimateTokenCount,
        classifyBlock,
        assembleBudgetedContext
    } = await import("./tools/draft_oa_reply");
    const { qdrant } = await import("./rag/qdrant.service");

    await t.test("rejects duplicated opinion texts as claim amendment", () => {
        const dupText = `意见陈述书\n\n尊敬的审查员：\n\n关于第一次审查意见通知书的答复如下...\n无须修改权利要求。`;
        const result = buildClaimAmendmentFromText(dupText);
        assert.strictEqual(result.shouldAmendClaims, false);

        const legitimateText = `意见陈述书\n\n尊敬的审查员：\n\n修改权利要求 1 如下：\n1. 一种方法...`;
        const resultLegit = buildClaimAmendmentFromText(legitimateText);
        assert.strictEqual(resultLegit.shouldAmendClaims, true);
    });

    await t.test("estimates tokens correctly with Chinese weight 1.5", () => {
        const chineseText = "测试文本"; // 4 chars -> 6 tokens
        const englishText = "test"; // 4 chars -> 2 tokens
        assert.strictEqual(estimateTokenCount(chineseText), 6);
        assert.strictEqual(estimateTokenCount(englishText), 2);
    });

    await t.test("classifies block roles and priority tiers correctly", () => {
        const oaBlock = classifyBlock("第一次审查意见通知书", "本申请具有创造性吗？");
        assert.strictEqual(oaBlock.role, "oa");
        assert.strictEqual(oaBlock.tier, 1);

        const claimsBlock = classifyBlock("权利要求书", "1. 一种图像识别方法");
        assert.strictEqual(claimsBlock.role, "claims");
        assert.strictEqual(claimsBlock.tier, 2);

        const priorArtBlock = classifyBlock("对比文件 D1", "D1公开了一种背景技术");
        assert.strictEqual(priorArtBlock.role, "prior_art");
        assert.strictEqual(priorArtBlock.tier, 3);
    });

    await t.test("assembleBudgetedContext allocates budget under normal bounds", () => {
        const tier1 = ["[审查意见]\n第一条意见"];
        const tier2 = ["[权利要求]\n第1条要求"];
        const spec = "说明书内容文本";
        const secondary = "对比文件 RAG 内容";

        const result = assembleBudgetedContext(tier1, tier2, spec, secondary, 100);
        assert.ok(result.includes("第一条意见"));
        assert.ok(result.includes("第1条要求"));
        assert.ok(result.includes("说明书"));
        assert.ok(result.includes("对比文件"));
        assert.ok(result.length <= 100);
    });

    await t.test("assembleBudgetedContext allocates pro-rata if Tier 1+2 alone exceeds budget", () => {
        const tier1 = ["A".repeat(800)];
        const tier2 = ["B".repeat(400)];
        const spec = "C".repeat(200);
        const secondary = "D".repeat(200);

        // Under pro-rata, budget is 300.
        // tier1 (800) + tier2 (400) = 1200.
        // oaBudget = Math.max(minFloor, Math.floor(300 * (800 / 1200))) = 200.
        // claimsBudget = Math.max(minFloor, 300 - 200 - 2) = 98.
        // So total is around 298.
        const result = assembleBudgetedContext(tier1, tier2, spec, secondary, 300);
        assert.ok(result.length <= 300);
        assert.ok(result.includes("A"));
        assert.ok(result.includes("B"));
        assert.strictEqual(result.includes("C"), false);
        assert.strictEqual(result.includes("D"), false);
    });

    await t.test("assembleBudgetedContext allocates pro-rata under highly asymmetric sizes", () => {
        const tier1 = ["A".repeat(900)];
        const tier2 = ["B".repeat(400)];
        const spec = "C".repeat(100);
        const secondary = "D".repeat(100);

        // Budget is 300.
        // Total tier1+2 = 1300.
        // overhead = 26 (OA truncation) + 26 (Claims truncation) + 2 (joiner) = 54.
        // available = 246.
        // oaBudget = Math.floor(246 * (900 / 1300)) = 170.
        // claimsBudget = 246 - 170 = 76.
        const result = assembleBudgetedContext(tier1, tier2, spec, secondary, 300);
        assert.ok(result.length <= 300);
        assert.ok(result.includes("A"));
        assert.ok(result.includes("B"));
        const bCount = (result.match(/B/g) || []).length;
        assert.ok(bCount >= 70 && bCount <= 80);
    });

    await t.test("assembleBudgetedContext allocates pro-rata under realistic high scale", () => {
        const tier1 = ["A".repeat(80_000)];
        const tier2 = ["B".repeat(30_000)];
        const spec = "C".repeat(10_000);
        const secondary = "D".repeat(10_000);

        // Budget is 90,000.
        // Total tier1+2 = 110,002.
        // overhead = 26 (OA truncation) + 26 (Claims truncation) + 2 (joiner) = 54.
        // available = 89,946.
        // oaBudget = Math.floor(89,946 * 80,000 / 110,002) = 65,414.
        // claimsBudget = 89,946 - 65,414 = 24,532.
        const result = assembleBudgetedContext(tier1, tier2, spec, secondary, 90_000);
        assert.ok(result.length <= 90_000);
        assert.ok(result.includes("A"));
        assert.ok(result.includes("B"));
        const bCount = (result.match(/B/g) || []).length;
        assert.strictEqual(bCount, 24_532);
    });

    await t.test("runMapReduceContextExtraction runs map-reduce parallel stages and returns reduced text", async () => {
        const originalFetch = globalThis.fetch;
        const chatCompletionCalls: any[] = [];
        
        globalThis.fetch = (async (url: any, init: any) => {
            const urlStr = String(url);
            if (urlStr.includes("/chat/completions")) {
                const body = JSON.parse(init.body);
                chatCompletionCalls.push({
                    model: body.model,
                    messages: body.messages
                });
                
                let content = "";
                // check if the model is one of our resolved models
                if (body.model === "ds-v4-flash" || body.model === "gemini/gemini-3.5-flash") {
                    content = `Extracted key facts from chunk: ${body.messages[1].content.slice(0, 10)}`;
                } else {
                    content = "Reduced final evidence map summarizing all chunks.";
                }
                
                return new Response(JSON.stringify({
                    choices: [{
                        message: { content },
                        finish_reason: "stop"
                    }]
                }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as any;

        const { runMapReduceContextExtraction } = await import("./tools/draft_oa_reply");
        try {
            // Document long enough to produce multiple chunks (e.g. 15,000 characters)
            const docText = "A".repeat(15000);
            const queries = ["test query"];
            const result = await runMapReduceContextExtraction(docText, queries, "test_session_id", 1000);
            
            assert.strictEqual(result, "Reduced final evidence map summarizing all chunks.");
            // 15,000 characters with 10,000 size and 1,000 overlap splits into 2 chunks
            assert.strictEqual(chatCompletionCalls.length, 3); // 2 maps + 1 reduce
            assert.ok(chatCompletionCalls[0].model.includes("flash"));
            assert.ok(chatCompletionCalls[1].model.includes("flash"));
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    await t.test("end-to-end Situation B flow routing test", async () => {
        const originalFetch = globalThis.fetch;
        let completionCallCount = 0;
        globalThis.fetch = (async (url: any, init: any) => {
            const urlStr = String(url);
            if (urlStr.endsWith("/v1/embeddings")) {
                return new Response(JSON.stringify({
                    data: [{ embedding: Array(1536).fill(0.1) }]
                }), { status: 200 });
            }
            if (urlStr.includes("/chat/completions")) {
                completionCallCount++;
                let content = "";
                if (completionCallCount === 1) {
                    content = JSON.stringify({
                        retrievalQueries: ["motivation", "prior art"],
                        checklist: ["Reasoning checklist item"],
                        report: {
                            combinationMotivationAnalysis: "motivation logic",
                            priorArtReasoning: "prior art logic"
                        }
                    });
                } else if (completionCallCount === 2) {
                    content = "### 关于权利要求1\n\n【事实对照】D1 未公开核心特征。";
                } else if (completionCallCount === 3) {
                    content = "NO_CLAIM_AMENDMENT";
                } else if (completionCallCount === 4) {
                    content = "### 一、结论\n答复合格。";
                } else {
                    content = "Mocked default response";
                }

                return new Response(JSON.stringify({
                    choices: [{
                        message: { content },
                        finish_reason: "stop"
                    }]
                }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as any;

        const originalDelete = qdrant.deleteCollection;
        const originalGet = qdrant.getCollection;
        const originalUpsert = qdrant.upsert;
        const originalSearch = qdrant.search;

        qdrant.deleteCollection = async (name: any) => ({ status: "ok" } as any);
        qdrant.getCollection = async (name: any) => ({
            config: { params: { vectors: { size: 1536 } } },
            points_count: 0
        } as any);
        qdrant.upsert = async (name: any, data: any) => ({ status: "ok" } as any);
        qdrant.search = async (name: any, data: any) => ([
            { id: 1, version: 1, score: 0.9, payload: { text: "reclaimed spec segment details" } }
        ] as any);

        const { draft_oa_reply } = await import("./tools/draft_oa_reply");

        // Synthesize long text to trigger Situation B (exceeding 800,000 token limit)
        // 800,000 tokens of Chinese text is roughly 533,333 Chinese characters.
        // We pass a context containing distinct blocks.
        const largeText = [
            "[第一次审查意见通知书]\n意见：" + "A".repeat(10_000),
            "[权利要求书]\n权利要求一：" + "B".repeat(10_000),
            "[说明书]\n本发明说明：" + "中".repeat(600_000),
            "[对比文件 D1]\nD1背景技术：" + "D".repeat(50_000)
        ].join("\n\n");

        try {
            const response = await draft_oa_reply.execute({
                strategyInstruction: "请起草针对D1创造性评价的答复。",
                __documentContext: largeText,
                __threadId: "test_thread_e2e_sit_b"
            });
            assert.ok(response);
            assert.strictEqual(response.error, undefined);
        } finally {
            globalThis.fetch = originalFetch;
            qdrant.deleteCollection = originalDelete;
            qdrant.getCollection = originalGet;
            qdrant.upsert = originalUpsert;
            qdrant.search = originalSearch;
        }
    });

    await t.test("isIncrementalEdit mode triggers correctly based on existing VFS files", async () => {
        const { draft_oa_reply, globalVFS } = await import("./tools/draft_oa_reply");

        const originalFetch = globalThis.fetch;
        let systemPrompts: string[] = [];
        globalThis.fetch = (async (url: any, init: any) => {
            const urlStr = String(url);
            if (urlStr.endsWith("/v1/embeddings")) {
                return new Response(JSON.stringify({
                    data: [{ embedding: Array(1536).fill(0.1) }]
                }), { status: 200 });
            }
            if (urlStr.includes("/chat/completions")) {
                const body = JSON.parse(init.body);
                systemPrompts.push(body.messages[0].content);
                const isStage0 = String(body.messages[0].content || "").includes("Stage 0 法律推理提取引擎");
                return new Response(JSON.stringify({
                    choices: [{
                        message: {
                            content: isStage0
                                ? JSON.stringify({
                                    applicationInfo: {},
                                    currentClaimVersion: { status: "needs_review" },
                                    responseMatrix: [],
                                    formalValidation: {},
                                    retrievalQueries: ["创造性 组合动机"],
                                })
                                : "### 争辩理由\n\n【事实对照】测试",
                        },
                        finish_reason: "stop"
                    }]
                }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as any;

        await globalVFS.runWithThread("test_incremental_mode", async () => {
            // opinion_response.txt is empty initially -> not incremental
            globalVFS.write("opinion_response.txt", "");

            try {
                // First run - not incremental
                await draft_oa_reply.execute({
                    strategyInstruction: "测试策略",
                    __threadId: "test_incremental_mode",
                    __documentContext: "doc content"
                });
                assert.ok(systemPrompts.some(p => p.includes("你是资深专利代理师") || p.includes("意见陈述书")));

                // Set opinion_response.txt -> should trigger incremental edit prompts
                (globalVFS as any).someUniqueMarker = "hello from test";
                globalVFS.write("opinion_response.txt", "existing draft opinion");
                systemPrompts.length = 0;
                
                await draft_oa_reply.execute({
                    strategyInstruction: "测试修改",
                    __threadId: "test_incremental_mode",
                    __documentContext: "doc content"
                });
                assert.ok(systemPrompts.some(p => p.includes("Existing Opinion Statement") || p.includes("Opinion Statement")));
            } finally {
                globalThis.fetch = originalFetch;
                globalVFS.write("opinion_response.txt", "");
                globalVFS.write("claims_amendment.txt", "");
            }
        });
    });
});

test("VFS and cyclic reading tools integration", async (t) => {
    const { read_canvas_draft } = await import("./tools/read_canvas_draft");
    const { read_document_section } = await import("./tools/read_document_section");
    const { globalVFS } = await import("./tools/draft_oa_reply");

    await t.test("read_canvas_draft reads VFS state", async () => {
        globalVFS.write("opinion_response.txt", "Test Opinion");
        globalVFS.write("claims_amendment.txt", "Test Claims");

        const result = await read_canvas_draft.execute({});
        assert.strictEqual(result.opinionResponse, "Test Opinion");
        assert.strictEqual(result.claimsAmendment, "Test Claims");

        globalVFS.write("opinion_response.txt", "");
        globalVFS.write("claims_amendment.txt", "");
    });

    await t.test("read_document_section extracts matched section", async () => {
        const docText = "[附件文档: doc1.pdf]\nThis is some keyword content of doc1.\n[附件文档: doc2.pdf]\nSome other content here.";
        const result = await read_document_section.execute({
            query: "keyword",
            docId: "doc1.pdf",
            __documentContext: docText
        });
        assert.ok(Array.isArray(result.matchedSections));
        assert.ok(result.matchedSections[0].includes("doc1"));
        assert.ok(result.matchedSections[0].includes("keyword"));
    });

    await t.test("read_document_section fetches an available workspace document on demand", async () => {
        const originalFetch = globalThis.fetch;
        const requestedUrls: string[] = [];
        globalThis.fetch = (async (input: string | URL | Request) => {
            requestedUrls.push(String(input));
            return new Response(JSON.stringify({
                ready: true,
                text: "审查员认为区别特征缺少创造性，但说明书第 42 段记载了对应技术效果。",
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;

        try {
            const result = await read_document_section.execute({
                query: "第 42 段",
                docId: "doc_oa",
                __documentContext: "",
                __availableDocuments: [{ docId: "doc_oa", filename: "审查意见通知书.pdf" }],
            });
            assert.strictEqual(result.source, "document_workspace");
            assert.ok(result.matchedSections[0].includes("第 42 段"));
            assert.ok(requestedUrls[0]!.includes("/api/v1/internal/documents/doc_oa/text"));
            assert.ok(requestedUrls[0]!.includes("wait=true"));
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    await t.test("read_document_section keeps indexed OA page reads on the fast parse path", async () => {
        const originalFetch = globalThis.fetch;
        const requestedUrls: string[] = [];
        globalThis.fetch = (async (input: string | URL | Request) => {
            requestedUrls.push(String(input));
            return new Response(JSON.stringify({ ready: true, text: "PAGE_ONEPAGE_TWO" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            });
        }) as typeof fetch;
        try {
            const result = await read_document_section.execute({
                docId: "doc_oa",
                pageNumber: 2,
                __documentContext: "[附件文档: oa.pdf]\nfront text that must not be returned",
                __availableDocuments: [{ docId: "doc_oa", filename: "oa.pdf" }],
                __oaDocumentIndex: [{
                    docId: "doc_oa",
                    pages: [{ pageNumber: 2, start: 8, end: 16 }],
                    sections: [],
                }],
            });
            assert.strictEqual(result.status, "success");
            assert.ok(result.matchedSections[0].includes("PAGE_TWO"));
            assert.ok(requestedUrls[0]!.includes("parseMode=default"));
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});

test("OA Strategy Payload: unified planner uses content signals from step 2 analysis", async (t) => {
    const originalFetch = globalThis.fetch;
    const originalLitellm = process.env.LITELLM_PROXY_BASE_URL;
    const originalKey = process.env.LITELLM_MASTER_KEY;
    const originalReviewModel = process.env.LEGAL_MODEL_REVIEW;

    process.env.LITELLM_PROXY_BASE_URL = "https://litellm.test";
    process.env.LITELLM_MASTER_KEY = "test_key";
    process.env.LEGAL_MODEL_REVIEW = "test-review-model";
    
    const { generateOaStrategyPayload } = await import("./stream/legal-stream");

    async function runStrategyPayloadCase(analysisPayload: Record<string, any>, plannerOptions: any[]) {
        let callCount = 0;
        let plannerSystemPrompt = "";

        globalThis.fetch = (async (url: any, opts: any) => {
            callCount++;
            if (callCount === 1) {
                return new Response(
                    JSON.stringify({
                        id: "resp_step2",
                        choices: [{
                            message: {
                                role: "assistant",
                                content: JSON.stringify(analysisPayload)
                            },
                            finish_reason: "stop"
                        }]
                    }),
                    { status: 200 }
                );
            } else {
                const body = JSON.parse(opts.body);
                plannerSystemPrompt = body.messages.find((m: any) => m.role === "system")?.content || "";
                return new Response(
                    JSON.stringify({
                        id: "resp_step3",
                        choices: [{
                            message: {
                                role: "assistant",
                                content: JSON.stringify({
                                    intro: "intro",
                                    question: "question",
                                    options: plannerOptions
                                })
                            },
                            finish_reason: "stop"
                        }]
                    }),
                    { status: 200 }
                );
            }
        }) as any;

        const result = await generateOaStrategyPayload("user query", undefined, {
            text: "doc context",
            sourceCount: 1,
            titles: ["doc.pdf"],
            totalChars: 100,
            truncated: false
        });

        return { result, callCount, plannerSystemPrompt };
    }

    await t.test("oaRound=3 with strong support and claim_spec_gap still allows clarification option", async () => {
        const { result, callCount, plannerSystemPrompt } = await runStrategyPayloadCase(
            {
                oa_round: 3,
                context_truncated: false,
                mischaracterized_terms: ["参照物"],
                missing_subject: true,
                spec_support: ["说明书[0033]/[0043]明确了参照物需来自预置路标库"],
                claim_spec_gap: {
                    exists: true,
                    feature: "参照物的性质（是否需预置路标库）",
                    spec_location: "[0033]/[0043]",
                    claim_text_covers_this: false
                },
                caseNotes: "说明书有具体支撑，权利要求未覆盖该区别特征。"
            },
            [
                {
                    id: "clarify",
                    label: "澄清式修改",
                    description: "依据说明书具体段落补入参照物性质。",
                    risk: "审查员已在本轮明确表态，此策略的说服难度相应上升。",
                    prompt: "采用澄清式修改策略。"
                },
                { id: "argue", label: "纯争辩", description: "保留当前权利要求文本。", risk: "授权不确定性较高。", prompt: "采用纯争辩策略。" }
            ]
        );

        assert.ok(result !== null);
        assert.strictEqual(callCount, 2);
        assert.ok(plannerSystemPrompt.includes("claim_spec_gap"), "Planner should receive claim/spec gap signal");
        assert.ok(plannerSystemPrompt.includes("与 oa_round 本身无因果关系"), "Planner should decouple round from strategy availability");
        assert.ok(plannerSystemPrompt.includes("但不要因此隐藏该选项"), "Planner should keep viable clarification options visible for later rounds");
        assert.ok(!plannerSystemPrompt.includes("绝对不要输出“澄清式修改”"), "Planner should not hard-ban clarification by round");
        assert.ok(result.options.some((option) => option.label.includes("澄清式修改")), "Clarification option should remain available when content signals support it");
        assert.ok(
            result.options.some((option) => option.risk.includes("审查员已在本轮明确表态")),
            "Later-round clarification option should carry round-related risk wording"
        );
    });

    await t.test("oaRound=1 without support does not manufacture clarification option", async () => {
        const { result, callCount, plannerSystemPrompt } = await runStrategyPayloadCase(
            {
                oa_round: 1,
                context_truncated: false,
                mischaracterized_terms: [],
                missing_subject: false,
                spec_support: [],
                claim_spec_gap: {
                    exists: false,
                    feature: "",
                    spec_location: "",
                    claim_text_covers_this: false
                },
                caseNotes: "未发现可支撑澄清式修改的具体说明书依据。"
            },
            [
                { id: "amend", label: "退让式修改", description: "通过实质性缩限应对驳回。", risk: "保护范围会收窄。", prompt: "采用退让式修改策略。" },
                { id: "argue", label: "纯争辩", description: "不修改权利要求。", risk: "若证据不足，授权不确定性较高。", prompt: "采用纯争辩策略。" }
            ]
        );

        assert.ok(result !== null);
        assert.strictEqual(callCount, 2);
        assert.ok(plannerSystemPrompt.includes("如果 spec_support 为空"), "Planner should be guided by missing content signals");
        assert.ok(!result.options.some((option) => option.label.includes("澄清")), "Clarification option should not appear when no content signal supports it");
    });

    globalThis.fetch = originalFetch;
    process.env.LITELLM_PROXY_BASE_URL = originalLitellm;
    process.env.LITELLM_MASTER_KEY = originalKey;
    process.env.LEGAL_MODEL_REVIEW = originalReviewModel;
});
