export type CatalogSourceQuality = {
    publishable: boolean;
    reason: "ok" | "empty" | "too_short" | "control_characters" | "opaque_identifier";
    visibleCharacterCount: number;
    longestTokenLength: number;
};

function characterKind(char: string): "whitespace" | "control" | "cjk" | "letter" | "digit" | "punctuation" {
    const code = char.codePointAt(0) ?? 0;
    if (char.trim().length === 0) return "whitespace";
    if ((code >= 0 && code < 32) || code === 127 || code === 0xfffd) return "control";
    if ((code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)) return "cjk";
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return "letter";
    if (code >= 48 && code <= 57) return "digit";
    return "punctuation";
}

/**
 * Determines whether a lightweight extraction is safe to show before the full
 * parser finishes. This validates extraction quality, not document intent/type.
 */
export function assessCatalogSourceQuality(value: string): CatalogSourceQuality {
    const text = String(value || "");
    let visibleCharacterCount = 0;
    let controlCharacterCount = 0;
    let cjkCharacterCount = 0;
    let punctuationCount = 0;
    let currentTokenLength = 0;
    let longestTokenLength = 0;
    let tokenCount = 0;
    let longestTokenHasLetter = false;
    let longestTokenHasDigit = false;
    let currentTokenHasLetter = false;
    let currentTokenHasDigit = false;

    const finishToken = () => {
        if (currentTokenLength === 0) return;
        tokenCount += 1;
        if (currentTokenLength > longestTokenLength) {
            longestTokenLength = currentTokenLength;
            longestTokenHasLetter = currentTokenHasLetter;
            longestTokenHasDigit = currentTokenHasDigit;
        }
        currentTokenLength = 0;
        currentTokenHasLetter = false;
        currentTokenHasDigit = false;
    };

    for (const char of text) {
        const kind = characterKind(char);
        if (kind === "whitespace") {
            finishToken();
            continue;
        }
        visibleCharacterCount += 1;
        if (kind === "control") controlCharacterCount += 1;
        if (kind === "cjk") cjkCharacterCount += 1;
        if (kind === "punctuation") punctuationCount += 1;
        if (kind === "letter" || kind === "digit") {
            currentTokenLength += 1;
            currentTokenHasLetter ||= kind === "letter";
            currentTokenHasDigit ||= kind === "digit";
        } else {
            finishToken();
        }
    }
    finishToken();

    if (visibleCharacterCount === 0) {
        return { publishable: false, reason: "empty", visibleCharacterCount, longestTokenLength };
    }
    if (visibleCharacterCount < 24) {
        return { publishable: false, reason: "too_short", visibleCharacterCount, longestTokenLength };
    }
    if (controlCharacterCount / visibleCharacterCount >= 0.02) {
        return { publishable: false, reason: "control_characters", visibleCharacterCount, longestTokenLength };
    }

    const opaqueIdentifier = cjkCharacterCount === 0
        && tokenCount <= 6
        && longestTokenLength >= 40
        && longestTokenLength / visibleCharacterCount >= 0.45
        && longestTokenHasLetter
        && longestTokenHasDigit
        && punctuationCount / visibleCharacterCount < 0.16;
    if (opaqueIdentifier) {
        return { publishable: false, reason: "opaque_identifier", visibleCharacterCount, longestTokenLength };
    }

    return { publishable: true, reason: "ok", visibleCharacterCount, longestTokenLength };
}
