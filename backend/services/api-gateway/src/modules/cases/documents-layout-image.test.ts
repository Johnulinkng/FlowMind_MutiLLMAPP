import assert = require("node:assert/strict");
import test = require("node:test");
import sharp = require("sharp");
import {
    resolveTranslationLayoutVisualBox,
    type TranslationLayoutBlock,
} from "@flowmind/contracts";
import {
    buildTranslatedFigureOverlaySvg,
    compositeTranslatedFigureOverlay,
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

test("legacy quarter-turned OCR runs shift back over their visible glyphs", () => {
    assert.deepEqual(
        resolveTranslationLayoutVisualBox({
            box2d: [654, 313, 666, 360],
            rotation: 270,
        }),
        [654, 266, 701, 278],
    );
});

test("physical visible-glyph boxes remain unchanged when rotation is metadata only", () => {
    assert.deepEqual(
        resolveTranslationLayoutVisualBox({
            box2d: [654, 266, 701, 278],
            rotation: 270,
        }),
        [654, 266, 701, 278],
    );
});

test("rotated figure labels cover the source box instead of landing beside it", () => {
    const label: TranslationLayoutBlock = {
        id: "page-19-firewall",
        kind: "figure_text",
        text: "防火墙",
        box2d: [654, 313, 666, 360],
        rotation: 270,
        readingOrder: 1,
        translate: true,
        segmentId: "seg_firewall",
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [label],
        { seg_firewall: "Firewall" },
        [130, 180, 774, 926],
        746,
        644,
    )!;

    assert.match(overlay, /rotate\(270 /);
    assert.match(overlay, /x="82\.00" y="518\.36"/);
    assert.doesNotMatch(overlay, /x="147\.00" y="501\.36"/);
});

test("translated figure overlay composites after a page crop is materialized", async () => {
    const sourcePage = await sharp({
        create: {
            width: 1400,
            height: 1800,
            channels: 3,
            background: "#f7f7f7",
        },
    }).png().toBuffer();
    const crop = await sharp(sourcePage)
        .extract({ left: 117, top: 283, width: 731, height: 509 })
        .png()
        .toBuffer();
    const label: TranslationLayoutBlock = {
        id: "cropped-label",
        kind: "figure_text",
        text: "防火墙",
        box2d: [200, 100, 500, 700],
        rotation: 0,
        readingOrder: 1,
        translate: true,
        segmentId: "seg_cropped",
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [label],
        { seg_cropped: "Firewall" },
        [100, 0, 900, 1000],
        731,
        509,
    )!;

    const result = await compositeTranslatedFigureOverlay(crop, overlay);
    const metadata = await sharp(result).metadata();

    assert.equal(metadata.width, 731);
    assert.equal(metadata.height, 509);
    assert.equal(result.readUInt32BE(0), 0x89504e47);
    assert.notDeepEqual(result, crop);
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

test("translated figure renderer infers a sideways drawing from physical glyph boxes", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "a", kind: "figure_text", text: "传输1端口", box2d: [649, 263, 724, 281], rotation: 0, readingOrder: 0, translate: true, segmentId: "seg_a" },
        { id: "b", kind: "figure_text", text: "向外溢出缓存器", box2d: [504, 296, 613, 314], rotation: 0, readingOrder: 1, translate: true, segmentId: "seg_b" },
        { id: "c", kind: "figure_text", text: "传输1监视器", box2d: [649, 334, 724, 352], rotation: 0, readingOrder: 2, translate: true, segmentId: "seg_c" },
        { id: "d", kind: "figure_text", text: "TLS/SSL", box2d: [284, 509, 350, 538], rotation: 0, readingOrder: 3, translate: false },
        { id: "e", kind: "figure_text", text: "移动控制", box2d: [149, 750, 176, 794], rotation: 0, readingOrder: 4, translate: true },
    ];
    const normalizationRotation = resolveTranslatedFigureNormalizationRotation(blocks);
    assert.equal(normalizationRotation, 90);

    const overlay = buildTranslatedFigureOverlaySvg(
        blocks,
        { seg_a: "Transmission 1 port", seg_b: "Outward overflow buffer", seg_c: "Transmission 1 monitor" },
        [100, 0, 900, 1000],
        1000,
        800,
        {},
        normalizationRotation,
    )!;
    assert.match(overlay, /rotate\(270 /);
    assert.match(overlay, /Transmission 1 port/);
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
