import assert = require("node:assert/strict");
import test = require("node:test");
import {
    buildIntentClassifierQuery,
    buildRecentIntentContext,
    cleanIntentHistoryContent,
    limitDocumentContextBlocks,
    normalizeLegalStreamIntent,
    summarizeCanvasWorkspace,
} from "./intent-context";

test("intent history excludes persisted canvas payloads", () => {
    const content = `已生成文书。\n\n__DRAFT_READY__\n__VFS_FILES__:very-large-payload\n\n${"正文".repeat(10_000)}`;
    assert.equal(cleanIntentHistoryContent(content), "已生成文书。");
});

test("recent intent context is bounded and keeps the newest turns", () => {
    const context = buildRecentIntentContext([
        { role: "user", content: "最早的问题" },
        { role: "assistant", content: "较早的回答" },
        { role: "user", content: "请给出 OA 策略" },
        { role: "assistant", content: "建议采用争辩并做窄幅修改" },
        { role: "user", content: "就按这个继续" },
    ], 3, 500);
    assert.equal(context.includes("最早的问题"), false);
    assert.equal(context.includes("请给出 OA 策略"), true);
    assert.equal(context.includes("就按这个继续"), true);
    assert.ok(context.length <= 500);
});

test("workspace summary carries identity and size without canvas body", () => {
    const summary = summarizeCanvasWorkspace({
        "canvas_artifacts.json": JSON.stringify({
            intent: "oa_drafting",
            artifacts: [{ id: "oa_opinion", title: "意见陈述书", kind: "oa_opinion", content: "长正文".repeat(5_000), status: "complete" }],
        }),
    });
    assert.equal(summary.intent, "oa_drafting");
    assert.equal(summary.artifacts[0]?.title, "意见陈述书");
    assert.equal(summary.artifacts[0]?.contentChars, 15_000);
    assert.equal(JSON.stringify(summary).includes("长正文"), false);
});

test("classifier query combines workflow, recent turns, and document names", () => {
    const query = buildIntentClassifierQuery({
        latestRequest: "按前面的方案继续",
        recentConversation: "Assistant: 建议采用窄幅修改",
        workflow: { activeIntent: "patent_oa_strategy", lastIntent: "patent_oa_strategy" },
        workspace: { intent: "oa_drafting", files: [], artifacts: [] },
        documents: [{ docId: "doc_1", filename: "审查意见通知书.pdf", scope: "previous" }],
    });
    assert.ok(query.includes("patent_oa_strategy"));
    assert.ok(query.includes("按前面的方案继续"));
    assert.ok(query.includes("审查意见通知书.pdf"));
    assert.ok(query.indexOf("[Latest User Request]") < query.indexOf("[Session Workflow State]"));
});

test("the model intent is the only routing decision", () => {
    assert.equal(normalizeLegalStreamIntent("translation"), "translation");
    assert.equal(normalizeLegalStreamIntent("patent_oa_strategy"), "patent_oa_strategy");
    assert.equal(normalizeLegalStreamIntent("patent_oa_draft"), "patent_oa_draft");
    assert.equal(normalizeLegalStreamIntent("unknown"), "other");
});

test("document context budget caps the combined payload", () => {
    const limited = limitDocumentContextBlocks(["A".repeat(8_000), "B".repeat(12_000)], 5_000);
    assert.ok(limited.reduce((sum, block) => sum + block.length, 0) <= 5_000);
    assert.equal(limited.length, 2);
});
