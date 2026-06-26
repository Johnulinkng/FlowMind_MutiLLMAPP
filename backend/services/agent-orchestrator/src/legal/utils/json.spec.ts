import test = require("node:test");
import assert = require("node:assert");
import { parseJsonObject } from './json';

test("parseJsonObject", async (t) => {
    await t.test("should parse valid JSON normally", () => {
        const valid = `{"description": "normal text"}`;
        const result = parseJsonObject(valid);
        assert.notStrictEqual(result, null);
        assert.strictEqual(result.description, "normal text");
    });

    await t.test("修复未转义引号", () => {
        const malformed = `{"description": "限定为"单张静态图片"的估算方式"}`;
        const result = parseJsonObject(malformed);
        assert.notStrictEqual(result, null);
        assert.ok(result.description.includes("单张静态图片"));
    });

    await t.test("should handle markdown code blocks wrapping JSON", () => {
        const wrapped = `\`\`\`json\n{\n    "description": "text"\n}\n\`\`\``;
        const result = parseJsonObject(wrapped);
        assert.notStrictEqual(result, null);
        assert.strictEqual(result.description, "text");
    });
});
