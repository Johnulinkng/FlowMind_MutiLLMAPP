import assert = require("node:assert/strict");
import test = require("node:test");
import sharp = require("sharp");
import type { TranslationLayoutBlock } from "@flowmind/contracts";
import {
    buildTranslatedFigureOverlaySvg,
    resolveTranslatedFigureNormalizationRotation,
} from "./translated-layout-image";

test("translated figure overlay replaces source labels inside the raster image", async () => {
    const label: TranslationLayoutBlock = {
        id: "page-18-label",
        kind: "figure_text",
        text: "应用程序端口控制",
        box2d: [300, 200, 380, 620],
        rotation: 0,
        readingOrder: 1,
        translate: true,
        segmentId: "seg_label",
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [label],
        { seg_label: "Application program port control" },
        [100, 0, 900, 1000],
        1000,
        800,
    )!;

    assert.match(overlay, /Application program port control/);
    assert.doesNotMatch(overlay, /应用程序端口控制/);
    assert.match(overlay, /<rect /);

    const source = await sharp({
        create: {
            width: 1000,
            height: 800,
            channels: 3,
            background: "#ffffff",
        },
    }).png().toBuffer();
    const translated = await sharp(source)
        .composite([{ input: Buffer.from(overlay) }])
        .png()
        .toBuffer();

    assert.equal(translated.readUInt32BE(0), 0x89504e47);
    assert.notDeepEqual(translated, source);
});

test("translated figure overlay preserves rotated label orientation", () => {
    const label: TranslationLayoutBlock = {
        id: "rotated-label",
        kind: "figure_text",
        text: "防火墙",
        box2d: [300, 200, 330, 500],
        rotation: 90,
        readingOrder: 1,
        translate: true,
        segmentId: "seg_rotated",
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [label],
        { seg_rotated: "Firewall" },
        [100, 0, 900, 1000],
        1000,
        800,
    )!;

    assert.match(overlay, /rotate\(90 /);
    assert.ok(overlay.replace(/<[^>]+>/g, "").includes("Firewall"));
});

test("translated figure renderer normalizes a diagram whose labels share one sideways orientation", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "a", kind: "figure_text", text: "A", box2d: [100, 100, 160, 220], rotation: 270, readingOrder: 0, translate: true },
        { id: "b", kind: "figure_text", text: "B", box2d: [240, 100, 300, 220], rotation: 270, readingOrder: 1, translate: true },
        { id: "c", kind: "figure_text", text: "C", box2d: [380, 100, 440, 220], rotation: 270, readingOrder: 2, translate: true },
        { id: "d", kind: "figure_text", text: "D", box2d: [520, 100, 580, 220], rotation: 0, readingOrder: 3, translate: true },
    ];

    assert.equal(resolveTranslatedFigureNormalizationRotation(blocks), 90);
    assert.equal(resolveTranslatedFigureNormalizationRotation(blocks.slice(0, 2)), 0);
});

test("translated figure overlay resolves persisted layout blocks by block id", () => {
    const cachedLabel: TranslationLayoutBlock = {
        id: "page-3-block-007",
        kind: "figure_text",
        text: "Controller",
        box2d: [250, 150, 310, 420],
        rotation: 0,
        readingOrder: 7,
        translate: true,
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [cachedLabel],
        {},
        [100, 0, 900, 1000],
        1000,
        800,
        { "page-3-block-007": "控制器" },
    )!;

    assert.match(overlay, /控制器/);
    assert.doesNotMatch(overlay, /Controller/);
});
