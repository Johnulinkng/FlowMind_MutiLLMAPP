import assert = require("node:assert/strict");
import test = require("node:test");
import { assessCatalogSourceQuality } from "./catalog-source-quality";

test("catalog source quality defers opaque hash-like extraction until full parsing", () => {
    const quality = assessCatalogSourceQuality("[first pages 1-1] 20b6dc4862d572b31HB83di8GVpVwYm7VvyYWOejmfPYNBJn");
    assert.equal(quality.publishable, false);
    assert.equal(quality.reason, "opaque_identifier");
});

test("catalog source quality accepts ordinary resume content", () => {
    const quality = assessCatalogSourceQuality("赵亮\n求职意向：Agent 开发工程师\n电话：15327848221\n教育背景\n武昌理工学院");
    assert.equal(quality.publishable, true);
});

test("catalog source quality accepts continuous Chinese body text without spaces", () => {
    const quality = assessCatalogSourceQuality("本申请实施例还提供一种第一设备包括处理器与处理器通信的存储器存储器用于存储指令并执行上述方法");
    assert.equal(quality.publishable, true);
});
