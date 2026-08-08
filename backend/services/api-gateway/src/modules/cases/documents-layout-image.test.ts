import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import test = require("node:test");
import sharp = require("sharp");
import {
    resolveTranslationLayoutMediaGroup,
    resolveTranslationLayoutVisualBox,
    type TranslationLayoutBlock,
    type TranslationLayoutPage,
} from "@flowmind/contracts";
import {
    buildTranslatedFigureOverlaySvg,
    buildTranslatedFigureCoverOverlaySvg,
    compositeTranslatedFigureOverlay,
    containsCjkText,
    dedupeTranslatedFigureBlocks,
    expandTranslatedFigureBlocksToDetectedCells,
    mapCroppedFigureBoxToSourcePage,
    mapNormalizedFigureBoxToSource,
    mapSourceFigureBoxToNormalizedCrop,
    mergeCroppedFigureLayout,
    mergeCroppedFigureLayoutAudits,
    mergeNormalizedFigureLayout,
    parseTesseractFigureTextLayout,
    resolveTranslatedFigureResidualCorrections,
    resolveTranslatedFigureNormalizationRotation,
    restoreTranslatedFigureLineArt,
} from "./translated-layout-image";

test("real S003 page 4 translated figure stays within the approved pixel golden", async () => {
    const fixtureDir = path.resolve(__dirname, "../../../../../..", "benchmarks/golden/scanned-patent");
    const source = await fs.promises.readFile(path.join(
        fixtureDir,
        "S003_US20040267698A1-page4-source-region.png",
    ));
    const golden = await fs.promises.readFile(path.join(
        fixtureDir,
        "S003_US20040267698A1-page4-translated-golden.png",
    ));
    const metadata = await sharp(source).metadata();
    assert.equal(metadata.width, 1271);
    assert.equal(metadata.height, 1229);

    const labels = [
        { id: "audio-a", pixels: [90, 337, 183, 428], target: "音频年轮数据" },
        { id: "image-a", pixels: [191, 337, 284, 428], target: "图像年轮数据" },
        { id: "low-a", pixels: [292, 337, 432, 428], target: "低分辨率年轮数据" },
        { id: "frame-a", pixels: [450, 328, 621, 432], target: "帧元数据年轮数据 LTC" },
        { id: "clip-a", pixels: [751, 330, 929, 428], target: "剪辑元数据转换表" },
        { id: "audio-side", pixels: [948, 334, 1041, 425], target: "音频年轮数据" },
        { id: "audio-b1", pixels: [92, 682, 184, 784], target: "音频年轮数据" },
        { id: "image-b1", pixels: [193, 682, 285, 784], target: "图像年轮数据" },
        { id: "low-b1", pixels: [294, 682, 435, 784], target: "低分辨率年轮数据" },
        { id: "frame-b1", pixels: [443, 682, 594, 790], target: "帧元数据年轮数据 LTC" },
        { id: "audio-b2", pixels: [606, 680, 696, 782], target: "音频年轮数据" },
        { id: "image-b2", pixels: [706, 680, 798, 782], target: "图像年轮数据" },
        { id: "low-b2", pixels: [808, 680, 948, 781], target: "低分辨率年轮数据" },
        { id: "frame-b2", pixels: [961, 681, 1132, 790], target: "帧元数据年轮数据 LTC" },
        { id: "clip-b1", pixels: [96, 853, 277, 950], target: "剪辑元数据转换表" },
        { id: "clip-b2", pixels: [299, 852, 479, 950], target: "剪辑元数据转换表" },
        { id: "clip-b3", pixels: [502, 851, 681, 950], target: "剪辑元数据转换表" },
    ] as const;
    const width = metadata.width!;
    const height = metadata.height!;
    const normalizedBox = (pixels: readonly [number, number, number, number]): [number, number, number, number] => [
        Math.round((pixels[1] / height) * 1000),
        Math.round((pixels[0] / width) * 1000),
        Math.round((pixels[3] / height) * 1000),
        Math.round((pixels[2] / width) * 1000),
    ];
    const blocks: TranslationLayoutBlock[] = labels.map((label, index) => {
        const [left, top, right, bottom] = label.pixels;
        return {
            id: label.id,
            segmentId: label.id,
            kind: "figure_text",
            text: label.id,
            box2d: normalizedBox([
                left + Math.min(12, Math.floor((right - left) * 0.12)),
                top + Math.min(18, Math.floor((bottom - top) * 0.18)),
                right - Math.min(12, Math.floor((right - left) * 0.12)),
                bottom - Math.min(14, Math.floor((bottom - top) * 0.15)),
            ]),
            rotation: 0,
            readingOrder: index,
            translate: true,
        };
    });
    const targets = Object.fromEntries(labels.map(label => [label.id, label.target]));
    const sourceBoxes = labels.map(label => normalizedBox(label.pixels));
    const coverSvg = buildTranslatedFigureCoverOverlaySvg(sourceBoxes, width, height)!;
    let actual = await compositeTranslatedFigureOverlay(source, coverSvg);
    actual = await restoreTranslatedFigureLineArt(actual, source);
    const fittedBlocks = await expandTranslatedFigureBlocksToDetectedCells(blocks, source);
    assert.equal(
        fittedBlocks.filter((block, index) => block.box2d.join(",") !== blocks[index]?.box2d.join(",")).length,
        labels.length,
    );
    for (const [index, fittedBlock] of fittedBlocks.entries()) {
        const [expectedLeft, expectedTop, expectedRight, expectedBottom] = labels[index]!.pixels;
        const [fittedTop, fittedLeft, fittedBottom, fittedRight] = fittedBlock.box2d;
        const fittedPixels = [
            Math.round((fittedLeft / 1000) * width),
            Math.round((fittedTop / 1000) * height),
            Math.round((fittedRight / 1000) * width),
            Math.round((fittedBottom / 1000) * height),
        ];
        const expectedPixels = [expectedLeft, expectedTop, expectedRight, expectedBottom];
        assert.ok(
            fittedPixels.every((value, coordinate) => Math.abs(value - expectedPixels[coordinate]!) <= 18),
            `${labels[index]!.id} detected cell ${fittedPixels.join(",")} missed expected ${expectedPixels.join(",")}`,
        );
    }
    const translatedSvg = buildTranslatedFigureOverlaySvg(
        fittedBlocks,
        targets,
        [0, 0, 1000, 1000],
        width,
        height,
        {},
        0,
        false,
    )!;
    actual = await compositeTranslatedFigureOverlay(actual, translatedSvg);

    const actualPixels = await sharp(actual).removeAlpha().raw().toBuffer();
    const goldenPixels = await sharp(golden).removeAlpha().raw().toBuffer();
    const sourcePixels = await sharp(source).removeAlpha().raw().toBuffer();
    assert.equal(actualPixels.length, goldenPixels.length);
    assert.equal(actualPixels.length, sourcePixels.length);
    const maximumPixelDifference = (left: Buffer, right: Buffer, pixel: number): number => {
        let maximum = 0;
        for (let channel = 0; channel < 3; channel += 1) {
            maximum = Math.max(
                maximum,
                Math.abs((left[pixel * 3 + channel] ?? 0) - (right[pixel * 3 + channel] ?? 0)),
            );
        }
        return maximum;
    };
    let absoluteDifference = 0;
    let changedPixels = 0;
    for (let pixel = 0; pixel < actualPixels.length / 3; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
            const difference = Math.abs(
                (actualPixels[pixel * 3 + channel] ?? 0)
                - (goldenPixels[pixel * 3 + channel] ?? 0),
            );
            absoluteDifference += difference;
        }
        if (maximumPixelDifference(actualPixels, goldenPixels, pixel) > 24) changedPixels += 1;
    }
    const pixelCount = actualPixels.length / 3;
    const meanAbsoluteDifference = absoluteDifference / actualPixels.length;
    const changedPixelRatio = changedPixels / pixelCount;
    assert.ok(
        meanAbsoluteDifference <= 6,
        `golden mean absolute pixel difference ${meanAbsoluteDifference.toFixed(4)} exceeded 6`,
    );
    assert.ok(
        changedPixelRatio <= 0.04,
        `golden changed-pixel ratio ${changedPixelRatio.toFixed(4)} exceeded 0.04`,
    );

    for (const label of labels) {
        const [left, top, right, bottom] = label.pixels;
        let regionChanged = 0;
        const regionPixels = (right - left) * (bottom - top);
        for (let y = top; y < bottom; y += 1) {
            for (let x = left; x < right; x += 1) {
                const pixel = y * width + x;
                if (maximumPixelDifference(actualPixels, sourcePixels, pixel) > 24) regionChanged += 1;
            }
        }
        const regionChangedRatio = regionChanged / regionPixels;
        assert.ok(
            regionChangedRatio >= 0.2,
            `${label.id} changed only ${(regionChangedRatio * 100).toFixed(2)}% of its source label cell`,
        );
    }

    let changedOutsideLabels = 0;
    let outsideLabelPixels = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            if (labels.some(label => {
                const [left, top, right, bottom] = label.pixels;
                return x >= left && x < right && y >= top && y < bottom;
            })) continue;
            outsideLabelPixels += 1;
            const pixel = y * width + x;
            if (maximumPixelDifference(actualPixels, sourcePixels, pixel) > 24) changedOutsideLabels += 1;
        }
    }
    const outsideChangedRatio = changedOutsideLabels / outsideLabelPixels;
    assert.ok(
        outsideChangedRatio <= 0.0015,
        `renderer changed ${(outsideChangedRatio * 100).toFixed(3)}% of pixels outside translated cells`,
    );
});

test("Tesseract figure TSV keeps each physical word in a tight normalized box", () => {
    const tsv = [
        "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
        "5\t1\t1\t1\t1\t1\t100\t100\t100\t50\t96\tFRAME",
        "5\t1\t1\t1\t1\t2\t220\t100\t80\t50\t91\tMETA",
        "5\t1\t2\t1\t1\t1\t400\t200\t50\t30\t5\tnoise",
    ].join("\n");
    const page = parseTesseractFigureTextLayout(tsv, 1000, 500);

    assert.equal(page.blocks.length, 2);
    assert.deepEqual(page.blocks.map(block => block.text), ["FRAME", "META"]);
    assert.deepEqual(page.blocks.map(block => block.box2d), [
        [200, 100, 300, 200],
        [200, 220, 300, 300],
    ]);
});

test("rotated figure OCR rebuilds one translated label per physical diagram cell", () => {
    const tsvRows = [
        [100, 100, "AUDIO"], [100, 130, "ANNUAL"], [100, 160, "RING"], [100, 190, "DATA"],
        [300, 100, "IMAGE"], [300, 130, "ANNUAL"], [300, 160, "RING"], [300, 190, "DATA"],
        [500, 100, "CLIP"], [500, 130, "METADATA"], [500, 160, "CONVERSION"], [500, 190, "TABLE"],
        [700, 100, "FRAME"], [700, 130, "META"], [700, 160, "DATA"],
    ];
    const tsv = [
        "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
        ...tsvRows.map(([left, top, text], index) =>
            `5\t1\t${index + 1}\t1\t1\t1\t${left}\t${top}\t100\t20\t96\t${text}`
        ),
    ].join("\n");
    const auditPage = parseTesseractFigureTextLayout(tsv, 1000, 1000);
    const sourceBlocks: TranslationLayoutBlock[] = [
        { id: "audio-source", segmentId: "audio-segment", kind: "figure_text", text: "AUDIO ANNUAL RING DATA", box2d: [700, 100, 800, 200], rotation: 270, readingOrder: 0, translate: true },
        { id: "image-source", segmentId: "image-segment", kind: "figure_text", text: "IMAGE ANNUAL RING DATA", box2d: [700, 300, 800, 400], rotation: 270, readingOrder: 1, translate: true },
        { id: "clip-source", segmentId: "clip-segment", kind: "figure_text", text: "CLIP METADATA CONVERSION TABLE", box2d: [700, 500, 800, 600], rotation: 270, readingOrder: 2, translate: true },
        { id: "frame-source", segmentId: "frame-segment", kind: "figure_text", text: "FRAME META DATA", box2d: [700, 700, 800, 800], rotation: 270, readingOrder: 3, translate: true },
    ];
    const corrections = resolveTranslatedFigureResidualCorrections(
        [auditPage],
        sourceBlocks,
        {
            "audio-segment": "音频年轮数据",
            "image-segment": "图像年轮数据",
            "clip-segment": "剪辑元数据转换表",
            "frame-segment": "帧元数据",
            "archive-segment": "归档帧",
        },
        {},
        [0, 0, 1000, 1000],
        90,
        [{ id: "archive-frame", segmentId: "archive-segment", kind: "figure_text", text: "ARCHIVE FRAME", box2d: [0, 0, 10, 10], rotation: 0, readingOrder: 0, translate: true }],
    );

    assert.equal(corrections.blocks.length, 4);
    assert.equal(corrections.sourceBoxes.length, 4);
    assert.deepEqual(new Set(Object.values(corrections.targets)), new Set([
        "音频年轮数据",
        "图像年轮数据",
        "剪辑元数据转换表",
        "帧元数据",
    ]));
    assert.ok(corrections.blocks.every(block => block.rotation === 0));
});

test("translated figure masking restores long source frame lines without restoring the background", async () => {
    const source = await sharp(Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">`
        + `<rect width="200" height="100" fill="white"/>`
        + `<path d="M10 20 H190 M10 80 H190 M20 10 V90 M180 10 V90" stroke="black" stroke-width="2"/>`
        + `</svg>`,
    )).png().toBuffer();
    const blank = await sharp({
        create: { width: 200, height: 100, channels: 3, background: "white" },
    }).png().toBuffer();
    const restored = await restoreTranslatedFigureLineArt(blank, source);
    const { data, info } = await sharp(restored).grayscale().raw().toBuffer({ resolveWithObject: true });
    assert.ok((data[20 * info.width + 100] ?? 255) < 80);
    assert.ok((data[50 * info.width + 100] ?? 0) > 240);
});

test("cell fitting leaves free-form figure labels at their audited coordinates", async () => {
    const source = await sharp({
        create: { width: 320, height: 180, channels: 3, background: "white" },
    }).png().toBuffer();
    const block: TranslationLayoutBlock = {
        id: "free-form-label",
        kind: "figure_text",
        text: "Controller",
        box2d: [320, 280, 460, 560],
        rotation: 0,
        readingOrder: 0,
        translate: true,
    };

    const fitted = await expandTranslatedFigureBlocksToDetectedCells([block], source);
    assert.deepEqual(fitted, [block]);
});

test("a prose-page figure crop does not absorb adjacent translated text", () => {
    const page: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "abstract", kind: "paragraph", text: "Abstract", box2d: [500, 80, 550, 500], rotation: 0, readingOrder: 0, translate: true },
            { id: "adjacent-footer", kind: "footer", text: "Claims 3 pages", box2d: [564, 580, 577, 860], rotation: 0, readingOrder: 1, translate: true },
            { id: "figure", kind: "figure", text: "", box2d: [633, 595, 738, 901], rotation: 0, readingOrder: 2, translate: false },
            { id: "label-a", kind: "figure_text", text: "Label A", box2d: [606, 620, 620, 680], rotation: 0, readingOrder: 3, translate: true },
            { id: "label-b", kind: "figure_text", text: "Label B", box2d: [680, 700, 694, 760], rotation: 0, readingOrder: 4, translate: true },
            { id: "label-c", kind: "figure_text", text: "Label C", box2d: [710, 800, 724, 860], rotation: 0, readingOrder: 5, translate: true },
            { id: "side-code", kind: "footer", text: "ISSN", box2d: [680, 966, 880, 985], rotation: 0, readingOrder: 6, translate: false },
        ],
    };

    const group = resolveTranslationLayoutMediaGroup(page, "figure")!;
    assert.equal(group.cropBox2d[0], 583);
    assert.equal(group.cropBox2d[3], 960);
    assert.ok(group.cropBox2d[0] > page.blocks[1]!.box2d[2]);
});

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
    assert.match(overlay, /<rect x="194\.00" y="196\.00" width="432\.00" height="88\.00"/);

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

test("translated figure overlay draws every cover before any translated text", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "a", segmentId: "a", kind: "figure_text", text: "甲", box2d: [100, 100, 150, 250], rotation: 0, readingOrder: 0, translate: true },
        { id: "b", segmentId: "b", kind: "figure_text", text: "乙", box2d: [140, 220, 190, 370], rotation: 0, readingOrder: 1, translate: true },
    ];
    const overlay = buildTranslatedFigureOverlaySvg(
        blocks,
        { a: "First label", b: "Second label" },
        [0, 0, 1000, 1000],
        1000,
        1000,
    )!;
    assert.ok(overlay.lastIndexOf("<rect") < overlay.indexOf("<text"));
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

test("a single translated word remains on one line in a narrow figure label", () => {
    const block: TranslationLayoutBlock = {
        id: "figure-caption",
        kind: "figure_text",
        text: "图",
        box2d: [300, 400, 330, 430],
        rotation: 0,
        readingOrder: 0,
        translate: true,
        segmentId: "caption",
    };
    const overlay = buildTranslatedFigureOverlaySvg(
        [block],
        { caption: "Figure" },
        [100, 0, 900, 1000],
        1000,
        800,
    )!;

    assert.match(overlay, />Figure<\/tspan>/);
    assert.doesNotMatch(overlay, />Figur<\/tspan>/);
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
    assert.match(overlay, /x="70\.00" y="518\.36" width="46\.00"/);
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
        ...Array.from({ length: 24 }, (_, index) => ({
            id: `reference-${index}`,
            kind: "figure_text" as const,
            text: String(660 + index),
            box2d: [200 + index, 500, 212 + index, 540] as [number, number, number, number],
            rotation: 0 as const,
            readingOrder: 5 + index,
            translate: false,
        })),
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
    assert.doesNotMatch(overlay, /rotate\(/);
    assert.match(overlay, /Transmission 1 port/);
});

test("normalized figure overlays keep opposite OCR rotations uniformly upright", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "dominant-a", segmentId: "a", kind: "figure_text", text: "FRAME META", box2d: [200, 200, 240, 340], rotation: 270, readingOrder: 0, translate: true },
        { id: "dominant-b", segmentId: "b", kind: "figure_text", text: "AUDIO DATA", box2d: [300, 200, 340, 340], rotation: 270, readingOrder: 1, translate: true },
        { id: "dominant-c", segmentId: "c", kind: "figure_text", text: "IMAGE DATA", box2d: [400, 200, 440, 340], rotation: 270, readingOrder: 2, translate: true },
        { id: "minority", segmentId: "d", kind: "figure_text", text: "CLIP DATA", box2d: [500, 200, 540, 340], rotation: 90, readingOrder: 3, translate: true },
    ];
    const rotation = resolveTranslatedFigureNormalizationRotation(blocks);
    assert.equal(rotation, 90);
    const overlay = buildTranslatedFigureOverlaySvg(
        blocks,
        { a: "Frame metadata", b: "Audio data", c: "Image data", d: "Clip data" },
        [100, 0, 900, 1000],
        800,
        1000,
        {},
        rotation,
    )!;
    assert.doesNotMatch(overlay, /rotate\(/);
    assert.match(overlay, />Clip<\/tspan>/);
    assert.match(overlay, />data<\/tspan>/);
});

test("continuous CJK figure labels wrap inside narrow normalized boxes", () => {
    const overlay = buildTranslatedFigureOverlaySvg(
        [{ id: "clip", segmentId: "clip", kind: "figure_text", text: "CLIP METADATA CONVERSION TABLE", box2d: [200, 200, 240, 360], rotation: 270, readingOrder: 0, translate: true }],
        { clip: "剪辑元数据转换表" },
        [100, 0, 900, 1000],
        800,
        1000,
        {},
        90,
    )!;
    assert.ok((overlay.match(/<tspan /g) || []).length > 1);
});

test("upright figure refinement maps physical label boxes back to the source page", () => {
    assert.deepEqual(
        mapNormalizedFigureBoxToSource([100, 200, 140, 500], 90),
        [500, 100, 800, 140],
    );
    assert.deepEqual(
        mapNormalizedFigureBoxToSource([100, 200, 140, 500], 270),
        [200, 860, 500, 900],
    );
});

test("cropped figure refinement maps label coordinates back into the full page", () => {
    assert.deepEqual(
        mapCroppedFigureBoxToSourcePage(
            [100, 200, 300, 500],
            [600, 500, 800, 900],
            0,
        ),
        [620, 580, 660, 700],
    );
    assert.deepEqual(
        mapCroppedFigureBoxToSourcePage(
            [100, 200, 300, 500],
            [100, 200, 900, 800],
            90,
        ),
        [500, 260, 740, 380],
    );
});

test("source figure coordinates map into the normalized crop as the inverse transform", () => {
    const crop: TranslationLayoutBlock["box2d"] = [100, 200, 900, 800];
    const source = mapCroppedFigureBoxToSourcePage([100, 200, 300, 500], crop, 90);
    assert.deepEqual(mapSourceFigureBoxToNormalizedCrop(source, crop, 90), [100, 200, 300, 500]);
});

test("translated figure residual repair reuses only spatially matched source translations", () => {
    const sourceBlocks: TranslationLayoutBlock[] = [
        {
            id: "application-port",
            segmentId: "segment-port",
            kind: "figure_text",
            text: "应用程序端口2",
            box2d: [200, 300, 260, 500],
            rotation: 0,
            readingOrder: 0,
            translate: true,
        },
        {
            id: "caption",
            segmentId: "segment-caption",
            kind: "figure_text",
            text: "图",
            box2d: [700, 600, 740, 680],
            rotation: 0,
            readingOrder: 1,
            translate: true,
        },
    ];
    const residualPage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "port-residual", kind: "figure_text", text: "应用程序端口2", box2d: [200, 300, 265, 510], rotation: 0, readingOrder: 0, translate: true },
            { id: "caption-residual", kind: "figure_text", text: "图 7C", box2d: [700, 600, 745, 700], rotation: 0, readingOrder: 1, translate: true },
            { id: "unrelated", kind: "figure_text", text: "不应覆盖", box2d: [20, 20, 50, 100], rotation: 0, readingOrder: 2, translate: true },
        ],
    };
    const corrections = resolveTranslatedFigureResidualCorrections(
        [residualPage, residualPage],
        sourceBlocks,
        { "segment-port": "Application port 2", "segment-caption": "Figure" },
        {},
        [0, 0, 1000, 1000],
        0,
    );
    assert.equal(corrections.blocks.length, 2);
    assert.equal(corrections.targets["residual-repair-application-port"], "Application port 2");
    assert.equal(corrections.targets["residual-repair-caption"], "Figure 7C");
    assert.ok(corrections.blocks.every(block => block.id !== "residual-repair-unrelated"));
    assert.equal(containsCjkText("Application port 2"), false);
    assert.equal(containsCjkText("应用程序端口2"), true);
});

test("translated figure residual repair also replaces Latin source labels", () => {
    const sourceBlocks: TranslationLayoutBlock[] = [{
        id: "clip-source",
        segmentId: "clip-segment",
        kind: "figure_text",
        text: "CLIP METADATA",
        box2d: [200, 300, 240, 480],
        rotation: 270,
        readingOrder: 0,
        translate: true,
    }];
    const residualPage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [{
            id: "clip-residual",
            kind: "figure_text",
            text: "CLIP METADATA",
            box2d: [300, 400, 360, 620],
            rotation: 0,
            readingOrder: 0,
            translate: true,
        }],
    };
    const corrections = resolveTranslatedFigureResidualCorrections(
        [residualPage],
        sourceBlocks,
        { "clip-segment": "剪辑元数据" },
        {},
        [0, 0, 1000, 1000],
        90,
    );
    assert.equal(corrections.blocks.length, 1);
    assert.equal(Object.values(corrections.targets)[0], "剪辑元数据");
});

test("translated figure residual repair ignores target text already present at the source location", () => {
    const corrections = resolveTranslatedFigureResidualCorrections(
        [{
            pageNumber: 1,
            width: 1000,
            height: 1000,
            blocks: [{
                id: "already-translated",
                kind: "figure_text",
                text: "translated target",
                box2d: [200, 300, 240, 480],
                rotation: 0,
                readingOrder: 0,
                translate: true,
            }],
        }],
        [{
            id: "clip-source",
            segmentId: "clip-segment",
            kind: "figure_text",
            text: "CLIP METADATA",
            box2d: [200, 300, 240, 480],
            rotation: 0,
            readingOrder: 0,
            translate: true,
        }],
        { "clip-segment": "translated target" },
        {},
        [0, 0, 1000, 1000],
        0,
    );

    assert.deepEqual(corrections, { blocks: [], targets: {}, eraseBoxes: [], sourceBoxes: [] });
});

test("translated figure source masks keep adjacent Tesseract lines in one label", () => {
    const corrections = resolveTranslatedFigureResidualCorrections(
        [{
            pageNumber: 1,
            width: 1000,
            height: 1000,
            blocks: [
                { id: "line-image", kind: "figure_text", text: "IMAGE", box2d: [110, 110, 140, 250], rotation: 0, readingOrder: 0, translate: true },
                { id: "line-annual", kind: "figure_text", text: "ANNUAL", box2d: [145, 110, 175, 250], rotation: 0, readingOrder: 1, translate: true },
            ],
        }],
        [{
            id: "image-ring-data",
            segmentId: "image-ring-data-segment",
            kind: "figure_text",
            text: "IMAGE ANNUAL RING DATA",
            box2d: [100, 100, 300, 300],
            rotation: 0,
            readingOrder: 0,
            translate: true,
        }],
        { "image-ring-data-segment": "image ring target" },
        {},
        [0, 0, 1000, 1000],
        0,
    );

    assert.deepEqual(corrections.sourceBoxes, [
        [110, 110, 140, 250],
        [145, 110, 175, 250],
    ]);
});

test("translated figure source audit relocates known text and erases an unvalidated duplicate", () => {
    const currentBlocks: TranslationLayoutBlock[] = [
        { id: "wrong-caption", segmentId: "wrong", kind: "figure_text", text: "图", box2d: [200, 300, 230, 350], rotation: 0, readingOrder: 0, translate: true },
        { id: "right-caption", segmentId: "right", kind: "figure_text", text: "图", box2d: [700, 300, 730, 350], rotation: 0, readingOrder: 1, translate: true },
        { id: "shifted-control", segmentId: "control", kind: "figure_text", text: "移动控制", box2d: [300, 700, 340, 820], rotation: 0, readingOrder: 2, translate: true },
    ];
    const fallbackBlocks: TranslationLayoutBlock[] = [
        { id: "known-status", segmentId: "status", kind: "figure_text", text: "状态收集器", box2d: [0, 0, 10, 10], rotation: 0, readingOrder: 0, translate: true },
    ];
    const auditPage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "actual-caption", kind: "figure_text", text: "图 2", box2d: [700, 300, 730, 380], rotation: 0, readingOrder: 0, translate: true },
            { id: "actual-status", kind: "figure_text", text: "状态收集器", box2d: [100, 100, 140, 260], rotation: 0, readingOrder: 1, translate: true },
            { id: "actual-control", kind: "figure_text", text: "移动控制", box2d: [500, 700, 540, 820], rotation: 0, readingOrder: 2, translate: true },
        ],
    };
    const corrections = resolveTranslatedFigureResidualCorrections(
        [auditPage],
        currentBlocks,
        { wrong: "Figure", right: "Figure", control: "Mobile control", status: "Status collector" },
        {},
        [0, 0, 1000, 1000],
        0,
        fallbackBlocks,
        false,
    );
    assert.equal(corrections.targets["residual-repair-right-caption"], undefined);
    assert.ok(Object.values(corrections.targets).includes("Status collector"));
    assert.deepEqual(corrections.eraseBoxes, [[200, 300, 230, 350], [300, 700, 340, 820]]);
});

test("sideways residual fragments receive trailing-axis cover tolerance", () => {
    const crop: TranslationLayoutBlock["box2d"] = [0, 0, 1000, 1000];
    const sourceBox = mapCroppedFigureBoxToSourcePage([400, 500, 450, 650], crop, 90);
    const corrections = resolveTranslatedFigureResidualCorrections(
        [{
            pageNumber: 1,
            width: 1000,
            height: 1000,
            blocks: [
                { id: "fragment", kind: "figure_text", text: "力控制", box2d: [410, 510, 450, 650], rotation: 0, readingOrder: 0, translate: true },
            ],
        }],
        [{ id: "control", segmentId: "control-segment", kind: "figure_text", text: "移动控制", box2d: sourceBox, rotation: 270, readingOrder: 0, translate: true }],
        { "control-segment": "Mobile control" },
        {},
        crop,
        90,
    );
    assert.equal(corrections.blocks[0]?.box2d[2], 450);
    assert.equal(corrections.blocks[0]?.box2d[3], 678);
});

test("translated figure renderer drops a shorter same-location title duplicate", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "complete", segmentId: "complete-segment", kind: "figure_text", text: "图 7C", box2d: [470, 361, 491, 470], rotation: 0, readingOrder: 0, translate: true },
        { id: "short", segmentId: "short-segment", kind: "figure_text", text: "图", box2d: [470, 362, 491, 389], rotation: 0, readingOrder: 1, translate: true },
    ];
    const deduped = dedupeTranslatedFigureBlocks(
        blocks,
        { "complete-segment": "FIG. 7C", "short-segment": "FIG." },
        {},
    );
    assert.deepEqual(deduped.map(block => block.id), ["complete"]);
});

test("translated figure renderer keeps the higher-quality near-identical OCR label", () => {
    const blocks: TranslationLayoutBlock[] = [
        { id: "good", segmentId: "good-segment", kind: "figure_text", text: "I/O装置A", box2d: [550, 540, 564, 610], rotation: 0, readingOrder: 0, translate: true },
        { id: "ocr-error", segmentId: "error-segment", kind: "figure_text", text: "/0装置A", box2d: [551, 541, 564, 610], rotation: 0, readingOrder: 1, translate: true },
    ];
    const deduped = dedupeTranslatedFigureBlocks(
        blocks,
        { "good-segment": "I/O Device A", "error-segment": "/0 Device A" },
        {},
    );
    assert.deepEqual(deduped.map(block => block.id), ["good"]);
});

test("cropped figure refinement updates matching labels without dropping unmatched labels", () => {
    const sourcePage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "figure", kind: "figure", text: "", box2d: [600, 500, 800, 900], rotation: 0, readingOrder: 0, translate: false },
            { id: "tower", kind: "figure_text", text: "发射塔", box2d: [620, 520, 640, 580], rotation: 0, readingOrder: 1, translate: true },
            { id: "firewall", kind: "figure_text", text: "防火墙", box2d: [700, 700, 720, 760], rotation: 0, readingOrder: 2, translate: true },
            { id: "caption", kind: "figure_text", text: "冬", box2d: [760, 780, 785, 810], rotation: 0, readingOrder: 3, translate: true },
        ],
    };
    const croppedPage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "cropped-figure", kind: "figure", text: "", box2d: [0, 0, 1000, 1000], rotation: 0, readingOrder: 0, translate: false },
            { id: "cropped-tower", kind: "figure_text", text: "发射塔", box2d: [200, 300, 260, 460], rotation: 0, readingOrder: 1, translate: true },
            { id: "cropped-caption", kind: "figure_text", text: "图 6A", box2d: [750, 700, 850, 840], rotation: 0, readingOrder: 2, translate: true },
            { id: "cropped-unmatched", kind: "figure_text", text: "额外标签", box2d: [50, 50, 100, 200], rotation: 0, readingOrder: 3, translate: true },
        ],
    };

    const merged = mergeCroppedFigureLayout(sourcePage, croppedPage, [580, 480, 820, 920], 0);
    assert.deepEqual(merged.blocks.find(block => block.id === "tower")?.box2d, [628, 612, 642, 682]);
    assert.deepEqual(merged.blocks.find(block => block.id === "firewall")?.box2d, [700, 700, 720, 760]);
    assert.equal(merged.blocks.find(block => block.id === "caption")?.text, "图 6A");
    assert.equal(merged.blocks.filter(block => block.kind === "figure_text").length, 3);
    assert.ok(merged.blocks.every(block => block.text !== "额外标签"));
});

test("repeated cropped audits append only corroborated missing labels and remove location duplicates", () => {
    const sourcePage: TranslationLayoutPage = {
        pageNumber: 19,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "figure", kind: "figure", text: "", box2d: [100, 100, 900, 900], rotation: 0, readingOrder: 0, translate: false },
            { id: "port-flat", kind: "figure_text", text: "传输2端口", box2d: [300, 300, 350, 390], rotation: 0, readingOrder: 1, translate: true },
            { id: "port-sideways", kind: "figure_text", text: "传输2端口", box2d: [302, 302, 352, 392], rotation: 270, readingOrder: 2, translate: true },
            { id: "system-short", kind: "figure_text", text: "系统", box2d: [500, 500, 530, 570], rotation: 270, readingOrder: 3, translate: true },
        ],
    };
    const audit = (
        statusBox: TranslationLayoutBlock["box2d"],
        includeOneOff: boolean,
        includeStatus = true,
        includeCompleteSystem = true,
    ): TranslationLayoutPage => ({
        pageNumber: 19,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "audit-figure", kind: "figure", text: "", box2d: [0, 0, 1000, 1000], rotation: 0, readingOrder: 0, translate: false },
            { id: "audit-port", kind: "figure_text", text: "传输2端口", box2d: [250, 688, 363, 750], rotation: 0, readingOrder: 1, translate: true },
            ...(includeStatus ? [{
                id: "audit-status",
                kind: "figure_text" as const,
                text: "状态收集器",
                box2d: statusBox,
                rotation: 0 as const,
                readingOrder: 2,
                translate: true,
            }] : []),
            ...(includeCompleteSystem ? [{
                id: "audit-system",
                kind: "figure_text" as const,
                text: "系统存储器",
                box2d: [500, 463, 588, 500] as TranslationLayoutBlock["box2d"],
                rotation: 0 as const,
                readingOrder: 3,
                translate: true,
            }] : []),
            ...(includeOneOff ? [{
                id: "audit-one-off",
                kind: "figure_text" as const,
                text: "单次误识别",
                box2d: [100, 100, 140, 240] as TranslationLayoutBlock["box2d"],
                rotation: 0 as const,
                readingOrder: 4,
                translate: true,
            }] : []),
        ],
    });

    const merged = mergeCroppedFigureLayoutAudits(
        sourcePage,
        [
            audit([450, 450, 500, 590], true, false, false),
            audit([455, 448, 505, 588], false),
            audit([452, 451, 502, 591], false),
        ],
        [100, 100, 900, 900],
        90,
    );
    const translatedLabels = merged.blocks.filter(block => block.kind === "figure_text" && block.translate);
    assert.equal(translatedLabels.filter(block => block.text === "状态收集器").length, 1);
    assert.equal(translatedLabels.filter(block => block.text === "传输2端口").length, 1);
    assert.equal(translatedLabels.find(block => block.text === "传输2端口")?.rotation, 270);
    assert.equal(translatedLabels.filter(block => block.text === "系统存储器").length, 1);
    assert.ok(translatedLabels.every(block => block.text !== "系统"));
    assert.ok(translatedLabels.every(block => block.text !== "单次误识别"));
});

test("enhanced audit variants do not overwrite native-audit label coordinates", () => {
    const sourcePage: TranslationLayoutPage = {
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "figure", kind: "figure", text: "", box2d: [0, 0, 1000, 1000], rotation: 0, readingOrder: 0, translate: false },
            { id: "label", kind: "figure_text", text: "状态", box2d: [50, 50, 100, 200], rotation: 0, readingOrder: 1, translate: true },
        ],
    };
    const audit = (box2d: TranslationLayoutBlock["box2d"]): TranslationLayoutPage => ({
        pageNumber: 1,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "audit-label", kind: "figure_text", text: "状态", box2d, rotation: 0, readingOrder: 0, translate: true },
        ],
    });

    const merged = mergeCroppedFigureLayoutAudits(
        sourcePage,
        [audit([100, 200, 150, 350]), audit([300, 400, 350, 550]), audit([500, 600, 550, 750])],
        [0, 0, 1000, 1000],
        0,
    );
    assert.deepEqual(merged.blocks.find(block => block.id === "label")?.box2d, [100, 200, 150, 350]);
    assert.equal(merged.blocks.filter(block => block.kind === "figure_text" && block.translate).length, 1);
});

test("upright figure refinement replaces unreliable sideways OCR coordinates", () => {
    const sourcePage: TranslationLayoutPage = {
        pageNumber: 19,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "header", kind: "header", text: "Drawings", box2d: [50, 400, 80, 600], rotation: 0, readingOrder: 0, translate: true },
            { id: "figure", kind: "figure", text: "", box2d: [120, 150, 800, 950], rotation: 0, readingOrder: 1, translate: false },
            { id: "wrong-a", kind: "figure_text", text: "状态收集器", box2d: [456, 468, 483, 520], rotation: 0, readingOrder: 2, translate: true },
            { id: "wrong-b", kind: "figure_text", text: "移动控制", box2d: [149, 750, 176, 794], rotation: 0, readingOrder: 3, translate: true },
            { id: "wrong-c", kind: "figure_text", text: "传输端口", box2d: [649, 263, 724, 281], rotation: 0, readingOrder: 4, translate: true },
        ],
    };
    const normalizedPage: TranslationLayoutPage = {
        pageNumber: 19,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "upright-figure", kind: "figure", text: "", box2d: [120, 100, 850, 900], rotation: 0, readingOrder: 0, translate: false },
            { id: "upright-a", kind: "figure_text", text: "状态收集器", box2d: [160, 410, 205, 550], rotation: 0, readingOrder: 1, translate: true },
            { id: "upright-b", kind: "figure_text", text: "移动控制", box2d: [430, 780, 475, 900], rotation: 0, readingOrder: 2, translate: true },
            { id: "upright-c", kind: "figure_text", text: "传输端口", box2d: [300, 180, 345, 330], rotation: 0, readingOrder: 3, translate: true },
        ],
    };

    const merged = mergeNormalizedFigureLayout(sourcePage, normalizedPage, 90);
    assert.equal(merged.blocks[0]?.id, "header");
    assert.deepEqual(merged.blocks[2]?.box2d, [450, 160, 590, 205]);
    assert.equal(merged.blocks[2]?.rotation, 270);
    assert.ok(merged.blocks.every(block => block.id !== "wrong-a"));
});

test("raster figure refinement also replaces shifted coordinates on an upright page", () => {
    const sourcePage: TranslationLayoutPage = {
        pageNumber: 23,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "body", kind: "paragraph", text: "Drawings", box2d: [50, 100, 80, 300], rotation: 0, readingOrder: 0, translate: true },
            { id: "figure", kind: "figure", text: "", box2d: [100, 200, 500, 800], rotation: 0, readingOrder: 1, translate: false },
            { id: "shifted-a", kind: "figure_text", text: "Label A", box2d: [160, 400, 180, 520], rotation: 0, readingOrder: 2, translate: true },
            { id: "shifted-b", kind: "figure_text", text: "Label B", box2d: [260, 400, 280, 520], rotation: 0, readingOrder: 3, translate: true },
            { id: "shifted-c", kind: "figure_text", text: "Label C", box2d: [360, 400, 380, 520], rotation: 0, readingOrder: 4, translate: true },
        ],
    };
    const rasterPage: TranslationLayoutPage = {
        pageNumber: 23,
        width: 1000,
        height: 1000,
        blocks: [
            { id: "raster-figure", kind: "figure", text: "", box2d: [100, 200, 500, 800], rotation: 0, readingOrder: 0, translate: false },
            { id: "raster-a", kind: "figure_text", text: "Label A", box2d: [160, 300, 180, 420], rotation: 0, readingOrder: 1, translate: true },
            { id: "raster-b", kind: "figure_text", text: "Label B", box2d: [260, 300, 280, 420], rotation: 0, readingOrder: 2, translate: true },
            { id: "raster-c", kind: "figure_text", text: "Label C", box2d: [360, 300, 380, 420], rotation: 0, readingOrder: 3, translate: true },
        ],
    };

    const merged = mergeNormalizedFigureLayout(sourcePage, rasterPage, 0);
    assert.equal(merged.blocks[0]?.id, "body");
    assert.deepEqual(merged.blocks[2]?.box2d, [160, 300, 180, 420]);
    assert.equal(merged.blocks[2]?.rotation, 0);
    assert.ok(merged.blocks.every(block => block.id !== "shifted-a"));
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
