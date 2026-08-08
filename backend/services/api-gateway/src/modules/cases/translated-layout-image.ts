import {
    resolveTranslationLayoutFigureNormalizationRotation,
    resolveTranslationLayoutVisualBox,
    type TranslationLayoutBlock,
    type TranslationLayoutBox,
    type TranslationLayoutNormalizationRotation,
    type TranslationLayoutPage,
} from "@flowmind/contracts";
import sharp = require("sharp");

export const resolveTranslatedFigureNormalizationRotation =
    resolveTranslationLayoutFigureNormalizationRotation;

export function mapNormalizedFigureBoxToSource(
    box: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutBox {
    const [yMin, xMin, yMax, xMax] = box;
    if (normalizationRotation === 90) {
        return [1000 - xMax, yMin, 1000 - xMin, yMax];
    }
    if (normalizationRotation === 270) {
        return [xMin, 1000 - yMax, xMax, 1000 - yMin];
    }
    if (normalizationRotation === 180) {
        return [1000 - yMax, 1000 - xMax, 1000 - yMin, 1000 - xMin];
    }
    return [...box];
}

export function mapCroppedFigureBoxToSourcePage(
    box: TranslationLayoutBox,
    cropBox2d: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutBox {
    const relative = mapNormalizedFigureBoxToSource(box, normalizationRotation);
    const cropHeight = Math.max(1, cropBox2d[2] - cropBox2d[0]);
    const cropWidth = Math.max(1, cropBox2d[3] - cropBox2d[1]);
    return [
        Math.round(cropBox2d[0] + (relative[0] / 1000) * cropHeight),
        Math.round(cropBox2d[1] + (relative[1] / 1000) * cropWidth),
        Math.round(cropBox2d[0] + (relative[2] / 1000) * cropHeight),
        Math.round(cropBox2d[1] + (relative[3] / 1000) * cropWidth),
    ];
}

export function mapSourceFigureBoxToNormalizedCrop(
    box: TranslationLayoutBox,
    cropBox2d: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutBox {
    const cropHeight = Math.max(1, cropBox2d[2] - cropBox2d[0]);
    const cropWidth = Math.max(1, cropBox2d[3] - cropBox2d[1]);
    const relative: TranslationLayoutBox = [
        Math.round(((box[0] - cropBox2d[0]) / cropHeight) * 1000),
        Math.round(((box[1] - cropBox2d[1]) / cropWidth) * 1000),
        Math.round(((box[2] - cropBox2d[0]) / cropHeight) * 1000),
        Math.round(((box[3] - cropBox2d[1]) / cropWidth) * 1000),
    ];
    const inverseRotation = (
        normalizationRotation === 90
            ? 270
            : normalizationRotation === 270
                ? 90
                : normalizationRotation
    ) as TranslationLayoutNormalizationRotation;
    return mapNormalizedFigureBoxToSource(relative, inverseRotation);
}

export function containsCjkText(value: string): boolean {
    for (const character of Array.from(value)) {
        const codePoint = character.codePointAt(0) ?? 0;
        if (
            (codePoint >= 0x3400 && codePoint <= 0x4dbf)
            || (codePoint >= 0x4e00 && codePoint <= 0x9fff)
            || (codePoint >= 0xf900 && codePoint <= 0xfaff)
        ) {
            return true;
        }
    }
    return false;
}

export interface TranslatedFigureResidualCorrections {
    blocks: TranslationLayoutBlock[];
    targets: Record<string, string>;
    eraseBoxes: TranslationLayoutBox[];
    sourceBoxes: TranslationLayoutBox[];
}

interface FigureSourceCandidate {
    block: TranslationLayoutBlock;
    target: string;
    tokenIdentities: string[];
    normalizedBox?: TranslationLayoutBox;
}

function isFigureIdentityCharacter(character: string): boolean {
    const codePoint = character.codePointAt(0) ?? 0;
    return (
        (codePoint >= 48 && codePoint <= 57)
        || (codePoint >= 65 && codePoint <= 90)
        || (codePoint >= 97 && codePoint <= 122)
        || (codePoint >= 0x3400 && codePoint <= 0x4dbf)
        || (codePoint >= 0x4e00 && codePoint <= 0x9fff)
        || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    );
}

function figureIdentityHasAsciiLetter(value: string): boolean {
    return Array.from(value).some(character => {
        const codePoint = character.codePointAt(0) ?? 0;
        return (codePoint >= 65 && codePoint <= 90) || (codePoint >= 97 && codePoint <= 122);
    });
}

function tokenizeFigureLabel(value: string): string[] {
    const tokens: string[] = [];
    let current = "";
    for (const character of Array.from(value.toLocaleLowerCase())) {
        if (isFigureIdentityCharacter(character)) {
            current += character;
        } else if (current) {
            tokens.push(current);
            current = "";
        }
    }
    if (current) tokens.push(current);
    return tokens;
}

function figureTokenMatchRank(residualIdentity: string, sourceToken: string): number {
    if (!residualIdentity || !sourceToken) return 2;
    if (residualIdentity === sourceToken) return 0;
    if (
        residualIdentity.length >= 3
        && sourceToken.length >= 3
        && (residualIdentity.includes(sourceToken) || sourceToken.includes(residualIdentity))
    ) {
        return 1;
    }
    if (
        residualIdentity.length === sourceToken.length
        && residualIdentity.length >= 4
        && figureLabelEditDistance(residualIdentity, sourceToken) <= 2
    ) {
        return 1;
    }
    return 2;
}

function splitJoinedFigureResidualFragments(
    residuals: TranslationLayoutBlock[],
    sourceTokens: string[],
): TranslationLayoutBlock[] {
    const distinctTokens = Array.from(new Set(sourceTokens))
        .filter(token => token.length >= 3)
        .sort((left, right) => right.length - left.length);
    return residuals.flatMap(residual => {
        const identity = compactFigureLabel(residual.text);
        if (identity.length < 6) return [residual];
        const matches: Array<{ start: number; end: number; token: string; rank: number }> = [];
        let offset = 0;
        while (offset < identity.length) {
            const remaining = identity.slice(offset);
            const candidates = distinctTokens.flatMap(token => {
                const comparedLength = Math.min(token.length, remaining.length);
                if (comparedLength < 3) return [];
                const fragment = remaining.slice(0, comparedLength);
                const rank = figureTokenMatchRank(fragment, token);
                return rank <= 1 ? [{ start: offset, end: offset + comparedLength, token, rank }] : [];
            }).sort((left, right) => left.rank - right.rank || right.end - right.start - (left.end - left.start));
            const matched = candidates[0];
            if (matched) {
                matches.push(matched);
                offset = matched.end;
            } else {
                offset += 1;
            }
        }
        if (matches.length < 2) return [residual];
        const width = Math.max(1, residual.box2d[3] - residual.box2d[1]);
        return matches.map((match, index): TranslationLayoutBlock => ({
            ...residual,
            id: `${residual.id}-fragment-${index + 1}`,
            text: identity.slice(match.start, match.end),
            box2d: [
                residual.box2d[0],
                Math.round(residual.box2d[1] + (match.start / identity.length) * width),
                residual.box2d[2],
                Math.round(residual.box2d[1] + (match.end / identity.length) * width),
            ],
        }));
    });
}

function resolvePhysicalFigureLabelStacks(
    residuals: TranslationLayoutBlock[],
    sourceCandidates: FigureSourceCandidate[],
): TranslatedFigureResidualCorrections | undefined {
    const templateByFirstToken = new Map<string, FigureSourceCandidate>();
    const internalTokens = new Set(sourceCandidates.filter(candidate => candidate.normalizedBox).flatMap(candidate =>
        candidate.tokenIdentities.length > 1 ? candidate.tokenIdentities.slice(1) : []
    ));
    for (const candidate of sourceCandidates) {
        const firstToken = candidate.tokenIdentities[0];
        if (!firstToken || internalTokens.has(firstToken)) continue;
        const existing = templateByFirstToken.get(firstToken);
        if (
            !existing
            || candidate.tokenIdentities.length > existing.tokenIdentities.length
            || (
                candidate.tokenIdentities.length === existing.tokenIdentities.length
                && compactFigureLabel(candidate.target).length > compactFigureLabel(existing.target).length
            )
        ) {
            templateByFirstToken.set(firstToken, candidate);
        }
    }
    if (templateByFirstToken.size === 0) return undefined;

    const expandedResiduals = splitJoinedFigureResidualFragments(
        residuals,
        sourceCandidates.flatMap(candidate => candidate.tokenIdentities),
    );
    const anchors = expandedResiduals.flatMap(residual => {
        const identity = compactFigureLabel(residual.text);
        const matched = Array.from(templateByFirstToken.entries())
            .map(([token, candidate]) => ({ token, candidate, rank: figureTokenMatchRank(identity, token) }))
            .filter(entry => entry.rank <= 1)
            .sort((left, right) => left.rank - right.rank || right.token.length - left.token.length)[0];
        return matched ? [{ residual, ...matched }] : [];
    }).sort((left, right) => {
        const leftY = (left.residual.box2d[0] + left.residual.box2d[2]) / 2;
        const rightY = (right.residual.box2d[0] + right.residual.box2d[2]) / 2;
        return leftY - rightY || left.residual.box2d[1] - right.residual.box2d[1];
    });
    if (anchors.length < 3) return undefined;

    const bands: typeof anchors[] = [];
    for (const anchor of anchors) {
        const centerY = (anchor.residual.box2d[0] + anchor.residual.box2d[2]) / 2;
        const band = bands.find(candidate => {
            const reference = candidate[0];
            if (!reference) return false;
            const referenceY = (reference.residual.box2d[0] + reference.residual.box2d[2]) / 2;
            return Math.abs(centerY - referenceY) <= 55;
        });
        if (band) band.push(anchor);
        else bands.push([anchor]);
    }

    const blocks: TranslationLayoutBlock[] = [];
    const targets: Record<string, string> = {};
    const sourceBoxes: TranslationLayoutBox[] = [];
    for (const band of bands) {
        band.sort((left, right) => left.residual.box2d[1] - right.residual.box2d[1]);
        const bandCenterY = band.reduce(
            (sum, anchor) => sum + (anchor.residual.box2d[0] + anchor.residual.box2d[2]) / 2,
            0,
        ) / band.length;
        for (const [anchorIndex, anchor] of band.entries()) {
            const previous = band[anchorIndex - 1];
            const next = band[anchorIndex + 1];
            const anchorCenterX = (anchor.residual.box2d[1] + anchor.residual.box2d[3]) / 2;
            const leftBoundary = previous
                ? (((previous.residual.box2d[1] + previous.residual.box2d[3]) / 2) + anchorCenterX) / 2
                : 0;
            const rightBoundary = next
                ? (anchorCenterX + ((next.residual.box2d[1] + next.residual.box2d[3]) / 2)) / 2
                : 1000;
            const templateTokens = anchor.candidate.tokenIdentities;
            const regionFragments = expandedResiduals.filter(residual => {
                const centerX = (residual.box2d[1] + residual.box2d[3]) / 2;
                const centerY = (residual.box2d[0] + residual.box2d[2]) / 2;
                return !(
                    centerX < leftBoundary
                    || centerX >= rightBoundary
                    || centerY < bandCenterY - 45
                    || centerY > bandCenterY + 105
                );
            });
            const matchedFragments = regionFragments.filter(residual => {
                const identity = compactFigureLabel(residual.text);
                return templateTokens.some(token => figureTokenMatchRank(identity, token) <= 1);
            });
            if (matchedFragments.length === 0) continue;
            for (const fragment of regionFragments) {
                if (matchedFragments.includes(fragment)) continue;
                const identity = compactFigureLabel(fragment.text);
                if (identity.length > 3) continue;
                const touchesMatchedRow = matchedFragments.some(matched => {
                    const verticalDistance = Math.abs(
                        (matched.box2d[0] + matched.box2d[2]) / 2
                        - (fragment.box2d[0] + fragment.box2d[2]) / 2
                    );
                    const horizontalGap = Math.max(
                        0,
                        Math.max(matched.box2d[1], fragment.box2d[1])
                        - Math.min(matched.box2d[3], fragment.box2d[3]),
                    );
                    return verticalDistance <= 16 && horizontalGap <= 22;
                });
                if (touchesMatchedRow) matchedFragments.push(fragment);
            }
            const coverFragments = regionFragments.filter(fragment =>
                figureIdentityHasAsciiLetter(fragment.text)
                || matchedFragments.includes(fragment)
            );
            const labelBox = coverFragments.reduce(
                (box, residual) => unionFigureBoxes(box, residual.box2d),
                anchor.residual.box2d,
            );
            sourceBoxes.push([
                Math.max(0, labelBox[0] - 12),
                Math.max(0, labelBox[1] - 8),
                Math.min(1000, labelBox[2] + 18),
                Math.min(1000, labelBox[3] + 8),
            ]);
            const blockId = `physical-label-${blocks.length + 1}`;
            blocks.push({
                ...anchor.candidate.block,
                id: blockId,
                segmentId: blockId,
                box2d: labelBox,
                rotation: 0,
                readingOrder: blocks.length,
            });
            targets[blockId] = anchor.candidate.target;
        }
    }
    if (blocks.length < 3) return undefined;
    return { blocks, targets, eraseBoxes: [], sourceBoxes };
}

export function parseTesseractFigureTextLayout(
    tsv: string,
    imageWidth: number,
    imageHeight: number,
): TranslationLayoutPage {
    const words: Array<{
        text: string;
        left: number;
        top: number;
        right: number;
        bottom: number;
    }> = [];
    for (const rawLine of tsv.split("\n").slice(1)) {
        const columns = rawLine.replace("\r", "").split("\t");
        if (columns.length < 12 || Number(columns[0]) !== 5) continue;
        const confidence = Number(columns[10]);
        const text = columns.slice(11).join("\t").trim();
        const left = Number(columns[6]);
        const top = Number(columns[7]);
        const width = Number(columns[8]);
        const height = Number(columns[9]);
        if (
            !text
            || !Number.isFinite(confidence)
            || confidence < 20
            || !Number.isFinite(left)
            || !Number.isFinite(top)
            || !Number.isFinite(width)
            || !Number.isFinite(height)
            || width <= 0
            || height <= 0
        ) {
            continue;
        }
        const characters = Array.from(text);
        const runs: Array<{ start: number; end: number; text: string }> = [];
        let runStart = -1;
        for (let index = 0; index <= characters.length; index += 1) {
            const character = characters[index];
            const accepted = character !== undefined && isFigureIdentityCharacter(character);
            if (accepted && runStart < 0) runStart = index;
            if ((accepted || runStart < 0) && index < characters.length) continue;
            if (runStart < 0) continue;
            const runEnd = index;
            runs.push({
                start: runStart,
                end: runEnd,
                text: characters.slice(runStart, runEnd).join(""),
            });
            runStart = -1;
        }
        const safeLength = Math.max(1, characters.length);
        for (const run of runs) {
            const singleRunInset = runs.length === 1 ? Math.min(2, width * 0.04) : 0;
            words.push({
                text: run.text,
                left: runs.length === 1
                    ? left + (run.start > 0 ? singleRunInset : 0)
                    : left + (run.start / safeLength) * width,
                top,
                right: runs.length === 1
                    ? left + width - (run.end < characters.length ? singleRunInset : 0)
                    : left + (run.end / safeLength) * width,
                bottom: top + height,
            });
        }
    }
    const safeWidth = Math.max(1, imageWidth);
    const safeHeight = Math.max(1, imageHeight);
    const coordinate = (value: number, size: number) => Math.max(
        0,
        Math.min(1000, Math.round((value / size) * 1000)),
    );
    const blocks = words.map((word, index): TranslationLayoutBlock => ({
        id: `tesseract-word-${String(index + 1).padStart(3, "0")}`,
        kind: "figure_text",
        text: word.text,
        box2d: [
            coordinate(word.top, safeHeight),
            coordinate(word.left, safeWidth),
            coordinate(word.bottom, safeHeight),
            coordinate(word.right, safeWidth),
        ],
        rotation: 0,
        readingOrder: index,
        translate: true,
    }));
    return { pageNumber: 1, width: 1000, height: 1000, blocks };
}

export function resolveTranslatedFigureResidualCorrections(
    residualPages: TranslationLayoutPage[],
    sourceBlocks: TranslationLayoutBlock[],
    translationTargets: Readonly<Record<string, string>>,
    translationBlockTargets: Readonly<Record<string, string>>,
    cropBox2d: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
    fallbackSourceBlocks: TranslationLayoutBlock[] = [],
    includeSpatialCorrections = true,
): TranslatedFigureResidualCorrections {
    const buildSourceCandidate = (block: TranslationLayoutBlock, currentCrop: boolean) => {
        if (block.kind !== "figure_text" || !block.translate || !block.text.trim()) return [];
        const target = String(
            (block.segmentId ? translationTargets[block.segmentId] : undefined)
            ?? translationBlockTargets[block.id]
            ?? "",
        ).trim();
        if (!target) return [];
        const sourceIdentity = compactFigureLabel(block.text);
        const targetIdentity = compactFigureLabel(target);
        if (!sourceIdentity || sourceIdentity === targetIdentity) return [];
        return [{
            block,
            target,
            tokenIdentities: tokenizeFigureLabel(block.text),
            normalizedBox: currentCrop
                ? mapSourceFigureBoxToNormalizedCrop(
                    resolveTranslationLayoutVisualBox(block),
                    cropBox2d,
                    normalizationRotation,
                )
                : undefined,
        }];
    };
    const currentCandidates = sourceBlocks.flatMap(block => buildSourceCandidate(block, true));
    const currentIds = new Set(currentCandidates.map(candidate => candidate.block.id));
    const sourceCandidates = [
        ...currentCandidates,
        ...fallbackSourceBlocks
            .filter(block => !currentIds.has(block.id))
            .flatMap(block => buildSourceCandidate(block, false)),
    ];
    if (sourceCandidates.length === 0) return { blocks: [], targets: {}, eraseBoxes: [], sourceBoxes: [] };
    const residualBlocks = residualPages.flatMap(page => page.blocks);
    if (
        includeSpatialCorrections
        && normalizationRotation
        && residualBlocks.some(block => block.id.startsWith("tesseract-word-"))
    ) {
        const physicalStacks = resolvePhysicalFigureLabelStacks(residualBlocks, sourceCandidates);
        if (physicalStacks) return physicalStacks;
    }
    const sourceIdentityCounts = new Map<string, number>();
    for (const candidate of sourceCandidates) {
        const identity = compactFigureLabel(candidate.block.text);
        sourceIdentityCounts.set(identity, (sourceIdentityCounts.get(identity) || 0) + 1);
    }
    const grouped = new Map<string, {
        source: (typeof sourceCandidates)[number];
        box2d: TranslationLayoutBox;
        rotation: 0 | 90 | 180 | 270;
        target: string;
    }>();
    const validatedCurrentIds = new Set<string>();
    const relocatedCurrentIds = new Set<string>();
    const sourceBoxes: TranslationLayoutBox[] = [];
    for (const residual of residualBlocks) {
        if (residual.kind !== "figure_text" || !residual.text.trim()) continue;
        const residualIdentity = compactFigureLabel(residual.text);
        const matched = sourceCandidates
            .map(source => {
                const distance = source.normalizedBox
                    ? figureLabelCenterDistance(source.normalizedBox, residual.box2d)
                    : Number.POSITIVE_INFINITY;
                const sharesLocation = Boolean(
                    source.normalizedBox
                    && figureLabelsShareLocation(source.normalizedBox, residual.box2d, distance)
                );
                const sourceIdentity = compactFigureLabel(source.block.text);
                const textRank = residualIdentity === sourceIdentity
                    ? 0
                    : residualIdentity.includes(sourceIdentity)
                        || sourceIdentity.includes(residualIdentity)
                        || (sharesLocation && figureLabelEditDistance(residualIdentity, sourceIdentity) <= 2)
                        ? 1
                        : 2;
                // The provisional image can contain already-translated target
                // text at the expected location. Spatial proximity alone must
                // never turn that target back into another repair label.
                if (textRank > 1) return undefined;
                // Repeated patent labels such as DATA or RING occur throughout
                // one drawing. Exact wording alone cannot relocate one of them;
                // require its audited glyph box to agree with the stored box.
                if (
                    source.normalizedBox
                    && !sharesLocation
                    && (sourceIdentityCounts.get(sourceIdentity) || 0) > 1
                ) {
                    return undefined;
                }
                return { source, distance, textRank, sharesLocation };
            })
            .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
            .sort((left, right) =>
                left.textRank - right.textRank
                || Number(right.sharesLocation) - Number(left.sharesLocation)
                || left.distance - right.distance
            )[0];
        if (!matched) continue;
        // Tesseract reports each physical text line separately. Adjacent lines
        // in one diagram cell (IMAGE / ANNUAL / RING / DATA) are all real
        // source glyph rows and must each receive their own tight mask.
        sourceBoxes.push(residual.box2d);
        if (matched.sharesLocation && matched.source.normalizedBox) {
            validatedCurrentIds.add(matched.source.block.id);
        } else if (matched.source.normalizedBox) {
            relocatedCurrentIds.add(matched.source.block.id);
        }
        if (matched.sharesLocation && !includeSpatialCorrections) continue;

        const replacement = replaceSourceTextWithTarget(
            residual.text,
            matched.source.block.text,
            matched.source.target,
        );
        const relocatedKey = matched.source.block.id;
        const existing = grouped.get(relocatedKey);
        if (existing) {
            existing.box2d = unionFigureBoxes(existing.box2d, residual.box2d);
            if (replacement.length > existing.target.length) existing.target = replacement;
            continue;
        }
        const matchedBox = matched.sharesLocation && matched.source.normalizedBox
            ? unionFigureBoxes(matched.source.normalizedBox, residual.box2d)
            : residual.box2d;
        grouped.set(relocatedKey, {
            source: matched.source,
            box2d: normalizationRotation && matched.textRank === 1
                ? expandFigureBoxTrailingAxis(matchedBox, 28)
                : matchedBox,
            rotation: residual.rotation,
            target: replacement,
        });
    }

    const blocks: TranslationLayoutBlock[] = [];
    const targets: Record<string, string> = {};
    for (const [sourceId, correction] of grouped) {
        const id = `residual-repair-${sourceId}`;
        blocks.push({
            ...correction.source.block,
            id,
            segmentId: id,
            box2d: correction.box2d,
            rotation: correction.rotation,
            readingOrder: blocks.length,
        });
        targets[id] = correction.target;
    }
    const eraseBoxes = currentCandidates.flatMap(candidate => {
        if (validatedCurrentIds.has(candidate.block.id) || !candidate.normalizedBox) return [];
        if (relocatedCurrentIds.has(candidate.block.id)) return [candidate.normalizedBox];
        const identity = compactFigureLabel(candidate.block.text);
        const matchingGroup = currentCandidates.filter(other =>
            compactFigureLabel(other.block.text) === identity
            && other.target === candidate.target
        );
        if (
            matchingGroup.length < 2
            || !matchingGroup.some(other => validatedCurrentIds.has(other.block.id))
        ) {
            return [];
        }
        return [candidate.normalizedBox];
    });
    return { blocks, targets, eraseBoxes, sourceBoxes };
}

export function dedupeTranslatedFigureBlocks(
    blocks: TranslationLayoutBlock[],
    translationTargets: Readonly<Record<string, string>>,
    translationBlockTargets: Readonly<Record<string, string>>,
): TranslationLayoutBlock[] {
    const targetFor = (block: TranslationLayoutBlock) => String(
        (block.segmentId ? translationTargets[block.segmentId] : undefined)
        ?? translationBlockTargets[block.id]
        ?? "",
    ).trim();
    return blocks.filter(block => {
        if (block.kind !== "figure_text" || !block.translate) return true;
        const identity = compactFigureLabel(block.text);
        const targetIdentity = compactFigureLabel(targetFor(block));
        if (!identity || !targetIdentity) return true;
        return !blocks.some(other => {
            if (other === block || other.kind !== "figure_text" || !other.translate) return false;
            const otherIdentity = compactFigureLabel(other.text);
            const otherTargetIdentity = compactFigureLabel(targetFor(other));
            const nearby = figureLabelsShareLocation(
                block.box2d,
                other.box2d,
                figureLabelCenterDistance(block.box2d, other.box2d),
            );
            if (!nearby) return false;
            if (
                otherIdentity.length > identity.length
                && otherTargetIdentity.length > targetIdentity.length
                && otherIdentity.includes(identity)
                && otherTargetIdentity.includes(targetIdentity)
            ) {
                return true;
            }
            if (
                figureLabelEditDistance(targetIdentity, otherTargetIdentity) > 2
            ) {
                return false;
            }
            return figureLabelQuality(otherIdentity, otherTargetIdentity)
                > figureLabelQuality(identity, targetIdentity);
        });
    });
}

function figureLabelEditDistance(left: string, right: string): number {
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
        const current = [leftIndex];
        for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
            current[rightIndex] = Math.min(
                (current[rightIndex - 1] ?? 0) + 1,
                (previous[rightIndex] ?? 0) + 1,
                (previous[rightIndex - 1] ?? 0) + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
            );
        }
        previous.splice(0, previous.length, ...current);
    }
    return previous[right.length] ?? Math.max(left.length, right.length);
}

function figureLabelQuality(sourceIdentity: string, targetIdentity: string): number {
    let asciiLetters = 0;
    for (const character of Array.from(targetIdentity)) {
        const codePoint = character.codePointAt(0) ?? 0;
        if (
            (codePoint >= 65 && codePoint <= 90)
            || (codePoint >= 97 && codePoint <= 122)
        ) {
            asciiLetters += 1;
        }
    }
    return asciiLetters * 100 + targetIdentity.length * 10 + sourceIdentity.length;
}

export function buildTranslatedFigureCoverOverlaySvg(
    boxes: TranslationLayoutBox[],
    imageWidth: number,
    imageHeight: number,
): string | null {
    if (boxes.length === 0) return null;
    const rectangles = boxes.map(box => {
        const left = (box[1] / 1000) * imageWidth;
        const top = (box[0] / 1000) * imageHeight;
        const width = Math.max(8, ((box[3] - box[1]) / 1000) * imageWidth);
        const height = Math.max(8, ((box[2] - box[0]) / 1000) * imageHeight);
        const paddingX = Math.max(2, Math.min(8, width * 0.12));
        const paddingY = Math.max(1.5, Math.min(5, height * 0.14));
        const coverLeft = Math.max(0, left - paddingX);
        const coverTop = Math.max(0, top - paddingY);
        const coverWidth = Math.min(imageWidth - coverLeft, width + paddingX * 2);
        const coverHeight = Math.min(imageHeight - coverTop, height + paddingY * 2);
        return `<rect x="${coverLeft.toFixed(2)}" y="${coverTop.toFixed(2)}" `
            + `width="${coverWidth.toFixed(2)}" height="${coverHeight.toFixed(2)}" fill="#ffffff"/>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}" viewBox="0 0 ${imageWidth} ${imageHeight}">${rectangles.join("")}</svg>`;
}

/**
 * Give translated labels the usable area of the diagram cell that contains
 * their audited glyphs. OCR word boxes are intentionally tight; using them as
 * text-layout boxes makes longer translations collide even when the source
 * drawing provides a much larger cell. A block is expanded only when the
 * source raster contains a complete nearby rectangle, so free-form diagrams
 * retain their original OCR geometry.
 */
export async function expandTranslatedFigureBlocksToDetectedCells(
    blocks: TranslationLayoutBlock[],
    sourceImage: Buffer,
): Promise<TranslationLayoutBlock[]> {
    if (blocks.length === 0) return blocks;
    const { data, info } = await sharp(sourceImage)
        .flatten({ background: "#ffffff" })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) return blocks;

    const dark = (x: number, y: number) => (
        x >= 0
        && y >= 0
        && x < info.width
        && y < info.height
        && (data[y * info.width + x] ?? 255) < 170
    );
    const longestDarkRun = (
        start: number,
        end: number,
        sample: (position: number) => boolean,
    ): number => {
        let longest = 0;
        let current = 0;
        let gap = 0;
        for (let position = start; position <= end; position += 1) {
            if (sample(position)) {
                current += 1;
                gap = 0;
            } else if (current > 0 && gap < 1) {
                current += 1;
                gap += 1;
            } else {
                longest = Math.max(longest, current - gap);
                current = 0;
                gap = 0;
            }
        }
        return Math.max(longest, current - gap);
    };
    const toPixelX = (value: number) => Math.round((value / 1000) * info.width);
    const toPixelY = (value: number) => Math.round((value / 1000) * info.height);
    const toLayoutX = (value: number) => Math.max(0, Math.min(1000, Math.round((value / info.width) * 1000)));
    const toLayoutY = (value: number) => Math.max(0, Math.min(1000, Math.round((value / info.height) * 1000)));

    return blocks.map(block => {
        const [yMin, xMin, yMax, xMax] = resolveTranslationLayoutVisualBox(block);
        const left = toPixelX(xMin);
        const right = toPixelX(xMax);
        const top = toPixelY(yMin);
        const bottom = toPixelY(yMax);
        const glyphWidth = Math.max(1, right - left);
        const glyphHeight = Math.max(1, bottom - top);
        const horizontalSearch = Math.min(180, Math.max(36, Math.round(glyphWidth * 1.35)));
        const verticalSearch = Math.min(130, Math.max(32, Math.round(glyphHeight * 1.2)));
        const verticalSampleTop = Math.max(0, top - verticalSearch);
        const verticalSampleBottom = Math.min(info.height - 1, bottom + verticalSearch);
        const horizontalSampleLeft = Math.max(0, left - horizontalSearch);
        const horizontalSampleRight = Math.min(info.width - 1, right + horizontalSearch);
        const minimumVerticalRun = Math.max(28, Math.round(glyphHeight * 0.82));
        const minimumHorizontalRun = Math.max(34, Math.round(glyphWidth * 0.55));

        const findVerticalBorder = (start: number, stop: number, step: -1 | 1): number | undefined => {
            for (let x = start; step < 0 ? x >= stop : x <= stop; x += step) {
                const run = longestDarkRun(
                    verticalSampleTop,
                    verticalSampleBottom,
                    y => dark(x, y),
                );
                if (run >= minimumVerticalRun) return x;
            }
            return undefined;
        };
        const findHorizontalBorder = (start: number, stop: number, step: -1 | 1): number | undefined => {
            for (let y = start; step < 0 ? y >= stop : y <= stop; y += step) {
                const run = longestDarkRun(
                    horizontalSampleLeft,
                    horizontalSampleRight,
                    x => dark(x, y),
                );
                if (run >= minimumHorizontalRun) return y;
            }
            return undefined;
        };

        const cellLeft = findVerticalBorder(left - 2, Math.max(0, left - horizontalSearch), -1);
        const cellRight = findVerticalBorder(right + 2, Math.min(info.width - 1, right + horizontalSearch), 1);
        const cellTop = findHorizontalBorder(top - 2, Math.max(0, top - verticalSearch), -1);
        const cellBottom = findHorizontalBorder(bottom + 2, Math.min(info.height - 1, bottom + verticalSearch), 1);
        if (
            cellLeft === undefined
            || cellRight === undefined
            || cellTop === undefined
            || cellBottom === undefined
        ) {
            return block;
        }
        const cellWidth = cellRight - cellLeft;
        const cellHeight = cellBottom - cellTop;
        if (
            cellWidth < glyphWidth
            || cellHeight < glyphHeight
            || cellWidth > Math.max(260, glyphWidth * 3.2)
            || cellHeight > Math.max(190, glyphHeight * 3.2)
        ) {
            return block;
        }
        return {
            ...block,
            box2d: [
                toLayoutY(cellTop + 3),
                toLayoutX(cellLeft + 3),
                toLayoutY(cellBottom - 3),
                toLayoutX(cellRight - 3),
            ],
            rotation: 0,
        };
    });
}

function replaceSourceTextWithTarget(residual: string, source: string, target: string): string {
    const sourceOffset = residual.indexOf(source);
    if (sourceOffset < 0) return target;
    return residual.slice(0, sourceOffset) + target + residual.slice(sourceOffset + source.length);
}

function unionFigureBoxes(left: TranslationLayoutBox, right: TranslationLayoutBox): TranslationLayoutBox {
    return [
        Math.min(left[0], right[0]),
        Math.min(left[1], right[1]),
        Math.max(left[2], right[2]),
        Math.max(left[3], right[3]),
    ];
}

function expandFigureBoxTrailingAxis(box: TranslationLayoutBox, padding: number): TranslationLayoutBox {
    return [
        box[0],
        box[1],
        box[2],
        Math.min(1000, box[3] + padding),
    ];
}

export function mergeCroppedFigureLayout(
    sourcePage: TranslationLayoutPage,
    croppedPage: TranslationLayoutPage,
    cropBox2d: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutPage {
    const croppedLabels = croppedPage.blocks.filter(block => block.kind === "figure_text");
    if (croppedLabels.length === 0) return sourcePage;

    const sourceLabels = sourcePage.blocks.filter(block =>
        block.kind === "figure_text" && figureBoxCenterFallsInside(block.box2d, cropBox2d)
    );
    if (sourceLabels.length === 0) return sourcePage;

    const sourceTextRotation = (360 - normalizationRotation) % 360 as 0 | 90 | 180 | 270;
    const mappedLabels = croppedLabels.map((block, index) => ({
        ...block,
        id: `page-${sourcePage.pageNumber}-crop-refined-${String(index + 1).padStart(3, "0")}`,
        box2d: mapCroppedFigureBoxToSourcePage(block.box2d, cropBox2d, normalizationRotation),
        rotation: normalizationRotation ? sourceTextRotation : block.rotation,
    }));
    const unusedMapped = new Set(mappedLabels.map((_, index) => index));
    let matchedCount = 0;
    const refinedBlocks = sourcePage.blocks.map(block => {
        if (!sourceLabels.some(label => label.id === block.id)) return block;
        const identity = compactFigureLabel(block.text);
        let matchIndex = mappedLabels.findIndex((candidate, index) =>
            unusedMapped.has(index) && compactFigureLabel(candidate.text) === identity
        );
        let exactTextMatch = matchIndex >= 0;
        if (matchIndex < 0) {
            const nearest = mappedLabels
                .map((candidate, index) => ({
                    candidate,
                    index,
                    distance: figureLabelCenterDistance(block.box2d, candidate.box2d),
                }))
                .filter(entry => unusedMapped.has(entry.index) && entry.candidate.translate === block.translate)
                .sort((left, right) => left.distance - right.distance)[0];
            if (nearest && figureLabelsShareLocation(block.box2d, nearest.candidate.box2d, nearest.distance)) {
                matchIndex = nearest.index;
                exactTextMatch = false;
            }
        }
        if (matchIndex < 0) return block;
        unusedMapped.delete(matchIndex);
        matchedCount += 1;
        const matched = mappedLabels[matchIndex]!;
        return {
            ...block,
            text: exactTextMatch ? block.text : matched.text,
            box2d: matched.box2d,
            rotation: matched.rotation,
            style: matched.style ?? block.style,
        };
    });
    if (matchedCount === 0) return sourcePage;
    return { ...sourcePage, blocks: refinedBlocks };
}

export function mergeCroppedFigureLayoutAudits(
    sourcePage: TranslationLayoutPage,
    croppedPages: TranslationLayoutPage[],
    cropBox2d: TranslationLayoutBox,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutPage {
    const merged = croppedPages[0]
        ? mergeCroppedFigureLayout(
            sourcePage,
            croppedPages[0],
            cropBox2d,
            normalizationRotation,
        )
        : sourcePage;
    if (croppedPages.length < 2) return merged;

    const sourceTextRotation = (360 - normalizationRotation) % 360 as 0 | 90 | 180 | 270;
    const mappedAudits = croppedPages.map((page, auditIndex) =>
        page.blocks
            .filter(block => block.kind === "figure_text")
            .map((block, index) => ({
                ...block,
                id: `page-${sourcePage.pageNumber}-crop-audit-${auditIndex + 1}-${String(index + 1).padStart(3, "0")}`,
                box2d: mapCroppedFigureBoxToSourcePage(block.box2d, cropBox2d, normalizationRotation),
                rotation: normalizationRotation ? sourceTextRotation : block.rotation,
            }))
    );
    const corroborated = mappedAudits.flatMap((audit, auditIndex) =>
        audit.filter(candidate => mappedAudits.some((otherAudit, otherAuditIndex) =>
            otherAuditIndex !== auditIndex
            && otherAudit.some(other =>
                other.translate === candidate.translate
                && figureLabelsShareLocation(
                    other.box2d,
                    candidate.box2d,
                    figureLabelCenterDistance(other.box2d, candidate.box2d),
                )
            )
        ))
    );
    let readingOrder = merged.blocks.reduce(
        (highest, block) => Math.max(highest, block.readingOrder),
        -1,
    ) + 1;
    const withCorroborated = [...merged.blocks];
    for (const candidate of corroborated) {
        const sameLocationIndex = withCorroborated.findIndex(block =>
            block.kind === "figure_text"
            && block.translate === candidate.translate
            && figureLabelsShareLocation(
                block.box2d,
                candidate.box2d,
                figureLabelCenterDistance(block.box2d, candidate.box2d),
            )
        );
        if (sameLocationIndex >= 0) {
            const existing = withCorroborated[sameLocationIndex]!;
            const existingIdentity = compactFigureLabel(existing.text);
            const candidateIdentity = compactFigureLabel(candidate.text);
            if (existingIdentity === candidateIdentity || existingIdentity.includes(candidateIdentity)) {
                continue;
            }
            if (candidateIdentity.includes(existingIdentity)) {
                withCorroborated[sameLocationIndex] = {
                    ...existing,
                    text: candidate.text,
                    box2d: candidate.box2d,
                    rotation: candidate.rotation,
                    style: candidate.style ?? existing.style,
                };
                continue;
            }
        }
        withCorroborated.push({ ...candidate, readingOrder });
        readingOrder += 1;
    }

    const accepted: TranslationLayoutBlock[] = [];
    for (const block of withCorroborated) {
        if (
            block.kind !== "figure_text"
            || !block.translate
            || !figureBoxCenterFallsInside(block.box2d, cropBox2d)
        ) {
            accepted.push(block);
            continue;
        }
        const duplicateIndex = accepted.findIndex(candidate =>
            candidate.kind === "figure_text"
            && candidate.translate
            && compactFigureLabel(candidate.text) === compactFigureLabel(block.text)
            && figureLabelsShareLocation(
                candidate.box2d,
                block.box2d,
                figureLabelCenterDistance(candidate.box2d, block.box2d),
            )
        );
        if (duplicateIndex < 0) {
            accepted.push(block);
            continue;
        }
        const existing = accepted[duplicateIndex]!;
        const existingHasExpectedRotation = existing.rotation === sourceTextRotation;
        const incomingHasExpectedRotation = block.rotation === sourceTextRotation;
        if (incomingHasExpectedRotation && !existingHasExpectedRotation) {
            accepted[duplicateIndex] = block;
        }
    }
    return { ...merged, blocks: accepted };
}

function figureBoxCenterFallsInside(
    box: TranslationLayoutBox,
    cropBox2d: TranslationLayoutBox,
): boolean {
    const centerY = (box[0] + box[2]) / 2;
    const centerX = (box[1] + box[3]) / 2;
    return centerY >= cropBox2d[0]
        && centerY <= cropBox2d[2]
        && centerX >= cropBox2d[1]
        && centerX <= cropBox2d[3];
}

function compactFigureLabel(value: string): string {
    return Array.from(value.trim().toLocaleLowerCase()).filter(isFigureIdentityCharacter).join("");
}

function figureLabelCenterDistance(
    left: TranslationLayoutBox,
    right: TranslationLayoutBox,
): number {
    const leftCenterY = (left[0] + left[2]) / 2;
    const leftCenterX = (left[1] + left[3]) / 2;
    const rightCenterY = (right[0] + right[2]) / 2;
    const rightCenterX = (right[1] + right[3]) / 2;
    return Math.hypot(leftCenterY - rightCenterY, leftCenterX - rightCenterX);
}

function figureLabelsShareLocation(
    left: TranslationLayoutBox,
    right: TranslationLayoutBox,
    centerDistance: number,
): boolean {
    const overlapWidth = Math.max(0, Math.min(left[3], right[3]) - Math.max(left[1], right[1]));
    const overlapHeight = Math.max(0, Math.min(left[2], right[2]) - Math.max(left[0], right[0]));
    if (overlapWidth > 0 && overlapHeight > 0) return true;
    const largestSpan = Math.max(
        left[2] - left[0],
        left[3] - left[1],
        right[2] - right[0],
        right[3] - right[1],
    );
    return centerDistance <= Math.max(24, largestSpan * 0.75);
}

export function mergeNormalizedFigureLayout(
    sourcePage: TranslationLayoutPage,
    normalizedPage: TranslationLayoutPage,
    normalizationRotation: TranslationLayoutNormalizationRotation,
): TranslationLayoutPage {
    const normalizedFigureBlocks = normalizedPage.blocks.filter(block =>
        block.kind === "figure" || block.kind === "figure_text"
    );
    const normalizedLabels = normalizedFigureBlocks.filter(block => block.kind === "figure_text");
    const sourceLabels = sourcePage.blocks.filter(block => block.kind === "figure_text");
    const normalizedMedia = normalizedFigureBlocks.filter(block => block.kind === "figure");
    const minimumLabelCount = Math.max(3, Math.ceil(sourceLabels.length * 0.7));
    if (normalizedMedia.length === 0 || normalizedLabels.length < minimumLabelCount) {
        return sourcePage;
    }

    const sourceTextRotation = (360 - normalizationRotation) % 360 as 0 | 90 | 180 | 270;
    const preservedBlocks = sourcePage.blocks.filter(block =>
        block.kind !== "figure" && block.kind !== "figure_text"
    );
    const mappedBlocks = normalizedFigureBlocks.map((block, index) => ({
        ...block,
        id: `page-${sourcePage.pageNumber}-refined-figure-${String(index + 1).padStart(3, "0")}`,
        box2d: mapNormalizedFigureBoxToSource(block.box2d, normalizationRotation),
        rotation: block.kind === "figure_text" ? sourceTextRotation : 0,
        readingOrder: preservedBlocks.length + index,
    }));
    return {
        ...sourcePage,
        blocks: [...preservedBlocks, ...mappedBlocks],
    };
}

export async function compositeTranslatedFigureOverlay(
    sourceImage: Buffer,
    overlaySvg: string,
): Promise<Buffer> {
    const metadata = await sharp(sourceImage).metadata();
    if (!metadata.width || !metadata.height) {
        throw new Error("Translated figure crop has no readable dimensions");
    }
    // Materialize the SVG at the crop's exact pixel dimensions before
    // compositing. Keeping extract + SVG composite in one lazy Sharp pipeline
    // can validate the overlay against the uncropped page on some regions and
    // reject an otherwise equal-sized image.
    const overlayImage = await sharp(Buffer.from(overlaySvg))
        .resize(metadata.width, metadata.height, { fit: "fill" })
        .png()
        .toBuffer();
    return sharp(sourceImage)
        .composite([{ input: overlayImage, left: 0, top: 0 }])
        .png()
        .toBuffer();
}

export async function restoreTranslatedFigureLineArt(
    repairedImage: Buffer,
    sourceImage: Buffer,
): Promise<Buffer> {
    const metadata = await sharp(sourceImage).metadata();
    if (!metadata.width || !metadata.height) return repairedImage;
    const { data: sourcePixels, info } = await sharp(sourceImage)
        .flatten({ background: "#ffffff" })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
    const linePixels = Buffer.alloc(info.width * info.height * 4);
    const restorePixel = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= info.width || y >= info.height) return;
        const sourceOffset = y * info.width + x;
        const value = sourcePixels[sourceOffset] ?? 255;
        if (value >= 220) return;
        const outputOffset = sourceOffset * 4;
        linePixels[outputOffset] = value;
        linePixels[outputOffset + 1] = value;
        linePixels[outputOffset + 2] = value;
        linePixels[outputOffset + 3] = 255;
    };
    const dark = (x: number, y: number) => (sourcePixels[y * info.width + x] ?? 255) < 150;
    for (let y = 0; y < info.height; y += 1) {
        let start = -1;
        for (let x = 0; x <= info.width; x += 1) {
            if (x < info.width && dark(x, y)) {
                if (start < 0) start = x;
                continue;
            }
            if (start >= 0 && x - start >= 24) {
                for (let lineX = start; lineX < x; lineX += 1) {
                    restorePixel(lineX, y - 1);
                    restorePixel(lineX, y);
                    restorePixel(lineX, y + 1);
                }
            }
            start = -1;
        }
    }
    for (let x = 0; x < info.width; x += 1) {
        let start = -1;
        for (let y = 0; y <= info.height; y += 1) {
            if (y < info.height && dark(x, y)) {
                if (start < 0) start = y;
                continue;
            }
            if (start >= 0 && y - start >= 28) {
                for (let lineY = start; lineY < y; lineY += 1) {
                    restorePixel(x - 1, lineY);
                    restorePixel(x, lineY);
                    restorePixel(x + 1, lineY);
                }
            }
            start = -1;
        }
    }
    const lineOverlay = await sharp(linePixels, {
        raw: { width: info.width, height: info.height, channels: 4 },
    }).png().toBuffer();
    return sharp(repairedImage)
        .composite([{ input: lineOverlay, left: 0, top: 0 }])
        .png()
        .toBuffer();
}

export function buildTranslatedFigureOverlaySvg(
    blocks: TranslationLayoutBlock[],
    translationTargets: Readonly<Record<string, string>>,
    cropBox2d: TranslationLayoutBox,
    imageWidth: number,
    imageHeight: number,
    translationBlockTargets: Readonly<Record<string, string>> = {},
    normalizationRotation: 0 | 90 | 180 | 270 = 0,
    includeCovers = true,
): string | null {
    const cropHeight = Math.max(1, cropBox2d[2] - cropBox2d[0]);
    const cropWidth = Math.max(1, cropBox2d[3] - cropBox2d[1]);
    const overlays = blocks.flatMap((block, blockIndex) => {
        const segmentId = block.segmentId;
        const translated = String(
            (segmentId ? translationTargets[segmentId] : undefined)
            ?? translationBlockTargets[block.id]
            ?? "",
        ).trim();
        if (!translated) return [];

        const visualBox = normalizationRotation
            ? mapSourceFigureBoxToNormalizedCrop(block.box2d, cropBox2d, normalizationRotation)
            : resolveTranslationLayoutVisualBox(block);
        const left = normalizationRotation
            ? (visualBox[1] / 1000) * imageWidth
            : ((visualBox[1] - cropBox2d[1]) / cropWidth) * imageWidth;
        const top = normalizationRotation
            ? (visualBox[0] / 1000) * imageHeight
            : ((visualBox[0] - cropBox2d[0]) / cropHeight) * imageHeight;
        const width = Math.max(8, normalizationRotation
            ? ((visualBox[3] - visualBox[1]) / 1000) * imageWidth
            : ((visualBox[3] - visualBox[1]) / cropWidth) * imageWidth);
        const height = Math.max(8, normalizationRotation
            ? ((visualBox[2] - visualBox[0]) / 1000) * imageHeight
            : ((visualBox[2] - visualBox[0]) / cropHeight) * imageHeight);
        // A normalized crop is already upright when this SVG is composited,
        // so translated text must be upright as well. This also prevents a
        // minority, opposite OCR rotation from adding an accidental half turn.
        const effectiveRotation = normalizationRotation ? 0 : block.rotation;
        const rotated = effectiveRotation === 90 || effectiveRotation === 270;
        const drawWidth = rotated ? height : width;
        const drawHeight = rotated ? width : height;
        const { lines, fontSize, lineHeight } = fitTranslatedFigureText(
            translated,
            drawWidth,
            drawHeight,
        );
        const centerX = left + width / 2;
        const centerY = top + height / 2;
        const textTop = centerY - ((lines.length - 1) * lineHeight) / 2;
        const tspans = lines.map((line, index) =>
            `<tspan x="${centerX.toFixed(2)}" y="${(textTop + index * lineHeight).toFixed(2)}">${escapeSvgText(line)}</tspan>`
        ).join("");
        const rotation = effectiveRotation
            ? ` transform="rotate(${effectiveRotation} ${centerX.toFixed(2)} ${centerY.toFixed(2)})"`
            : "";
        // Horizontal labels usually sit inside flowchart cells. A generous
        // white rectangle removes the cell border and connector lines along
        // with the source glyphs, so keep ordinary covers tight to the OCR
        // glyph box. Quarter-turned patent labels retain their asymmetric
        // tolerance because those providers report a shifted pre-rotation box.
        const paddingX = normalizationRotation
            ? Math.max(4, Math.min(14, Math.max(width * 0.12, height * 0.06)))
            : rotated
            ? Math.max(10, Math.min(32, Math.max(width * 0.16, height * 1.1)))
            : Math.max(2, Math.min(6, Math.max(width * 0.035, height * 0.2)));
        const paddingBeforeX = normalizationRotation
            ? paddingX
            : rotated
            ? Math.max(16, Math.min(22, Math.max(width * 0.4, height * 0.14)))
            : paddingX;
        const paddingAfterX = normalizationRotation
            ? paddingX
            : rotated
            ? Math.max(18, Math.min(32, Math.max(width * 0.55, height * 0.26)))
            : paddingX;
        const paddingY = normalizationRotation
            ? Math.max(3, Math.min(10, height * 0.12))
            : rotated
            ? Math.max(4, Math.min(14, height * 0.12))
            : Math.max(1.5, Math.min(4, height * 0.18));
        const coverLeft = Math.max(0, left - paddingBeforeX);
        const coverTop = Math.max(0, top - paddingY);
        const coverWidth = Math.max(1, Math.min(
            imageWidth - coverLeft,
            width + paddingBeforeX + paddingAfterX,
        ));
        const coverHeight = Math.max(1, Math.min(imageHeight - coverTop, height + paddingY * 2));
        const clipId = `translated-figure-label-${blockIndex}`;

        return [{
            clip: `<clipPath id="${clipId}"><rect x="${coverLeft.toFixed(2)}" y="${coverTop.toFixed(2)}" `
                + `width="${coverWidth.toFixed(2)}" height="${coverHeight.toFixed(2)}"/></clipPath>`,
            cover: `<rect x="${coverLeft.toFixed(2)}" y="${coverTop.toFixed(2)}" `
                + `width="${coverWidth.toFixed(2)}" `
                + `height="${coverHeight.toFixed(2)}" `
                + `rx="1.5" fill="#ffffff"/>`,
            text: `<text${rotation} clip-path="url(#${clipId})" x="${centerX.toFixed(2)}" y="${centerY.toFixed(2)}" `
                + `fill="#111111" font-family="Noto Sans CJK SC, WenQuanYi Zen Hei, Droid Sans Fallback, sans-serif" `
                + `font-size="${fontSize.toFixed(2)}" font-weight="500" text-anchor="middle" dominant-baseline="middle">${tspans}</text>`,
        }];
    });
    if (overlays.length === 0) return null;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}" viewBox="0 0 ${imageWidth} ${imageHeight}">`
        + `<defs>${overlays.map(overlay => overlay.clip).join("")}</defs>`
        + (includeCovers ? overlays.map(overlay => overlay.cover).join("") : "")
        + overlays.map(overlay => overlay.text).join("")
        + `</svg>`;
}

function fitTranslatedFigureText(
    text: string,
    width: number,
    height: number,
): { lines: string[]; fontSize: number; lineHeight: number } {
    const words = text.split(/\s+/).filter(Boolean);
    const wrapByCharacter = words.length <= 1 && containsCjkText(text);
    const units = words.length > 1
        ? words
        : wrapByCharacter
            ? Array.from(text)
            : [text];
    const maxLines = Math.max(1, Math.min(6, Math.floor(height / 7)));
    let best = { lines: [text], fontSize: 3.5, lineHeight: 4 };

    for (let lineCount = 1; lineCount <= maxLines; lineCount += 1) {
        const totalWeight = units.reduce((sum, unit) => sum + figureTextWeight(unit), 0)
            + Math.max(0, units.length - 1) * 0.45;
        const targetWeight = Math.max(1, totalWeight / lineCount);
        const lines: string[] = [];
        let current = "";
        let currentWeight = 0;
        for (const unit of units) {
            const separator = words.length > 1 && current ? " " : "";
            const unitWeight = figureTextWeight(unit) + (separator ? 0.45 : 0);
            if (current && currentWeight + unitWeight > targetWeight * 1.18 && lines.length < lineCount - 1) {
                lines.push(current);
                current = unit;
                currentWeight = figureTextWeight(unit);
            } else {
                current += `${separator}${unit}`;
                currentWeight += unitWeight;
            }
        }
        if (current) lines.push(current);
        const maxWeight = Math.max(...lines.map(line => figureTextWeight(line)), 1);
        const fontSize = Math.max(3.5, Math.min(
            height / Math.max(1.25, lines.length * 1.2),
            width / (maxWeight * 0.95),
            20,
        ));
        if (fontSize > best.fontSize) {
            best = {
                lines,
                fontSize,
                lineHeight: fontSize * 1.06,
            };
        }
    }
    return best;
}

function figureTextWeight(value: string): number {
    return Array.from(value).reduce((sum, character) =>
        sum + (character.codePointAt(0)! > 0xff ? 1 : 0.58), 0);
}

function escapeSvgText(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll("\"", "&quot;")
        .replaceAll("'", "&apos;");
}
