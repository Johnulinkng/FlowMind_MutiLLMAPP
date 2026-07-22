import assert = require("node:assert/strict");
import test = require("node:test");
import { assistantVisibleTextForUsage, estimateVisibleAgentUsage } from "./legal-stream-usage";

test("usage estimation excludes durable Base64 VFS and draft envelopes", () => {
    const visible = "翻译已完成，请重点核对术语。";
    const content = `${visible}\n\n__DRAFT_READY__\n__VFS_FILES__:${"A".repeat(2_000_000)}\n\n正文`;
    assert.equal(assistantVisibleTextForUsage(content), visible);
    const usage = estimateVisibleAgentUsage({
        expandedQuery: "翻译附件",
        historyContents: [`旧回复\n\n__DRAFT_READY__\n__VFS_FILES__:${"B".repeat(2_000_000)}`],
        persistedAssistantContent: content,
    });
    assert.ok(usage.completionTokens < 100);
    assert.ok(usage.promptTokens < 100);
});
