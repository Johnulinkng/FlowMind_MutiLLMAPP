import * as fs from "node:fs";
import * as path from "node:path";
import type { TranslationSegment } from "@flowmind/contracts";
import type { SupportedTranslationLanguage } from "../prompts";

interface PatentFixedTerm {
    zh: string;
    en: string;
    type: string;
    scope: string;
    priority: string;
    forbidden: string;
    note: string;
    source: string;
}

interface PatentConditionalTermRule extends PatentFixedTerm {}

interface PatentPromptRule {
    rule_id: string;
    category: string;
    scope: string;
    requirement: string;
    preferred: string;
    avoid: string;
    source_clause: string;
    source_file: string;
    priority: string;
    note: string;
}

interface PatentStandardsBundle {
    fixedTerms: PatentFixedTerm[];
    conditionalRules: PatentConditionalTermRule[];
    promptRules: PatentPromptRule[];
}

const FIXED_TERMS_FILE = "patent-translation-fixed-terminology.csv";
const CONDITIONAL_RULES_FILE = "patent-translation-conditional-terminology-rules.csv";
const PROMPT_RULES_FILE = "patent-translation-prompt-rules.csv";
const MAX_FIXED_TERMS = Number(process.env.PATENT_TRANSLATION_FIXED_TERM_LIMIT || 48);
const MAX_CONDITIONAL_RULES = Number(process.env.PATENT_TRANSLATION_CONDITIONAL_RULE_LIMIT || 24);
const MAX_PROMPT_RULES = Number(process.env.PATENT_TRANSLATION_PROMPT_RULE_LIMIT || 18);

let cachedStandards: PatentStandardsBundle | null = null;

function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "\"") {
            if (quoted && text[i + 1] === "\"") {
                cell += "\"";
                i += 1;
            } else {
                quoted = !quoted;
            }
            continue;
        }
        if (ch === "," && !quoted) {
            row.push(cell);
            cell = "";
            continue;
        }
        if ((ch === "\n" || ch === "\r") && !quoted) {
            if (ch === "\r" && text[i + 1] === "\n") i += 1;
            row.push(cell);
            if (row.some((value) => value.trim())) rows.push(row);
            row = [];
            cell = "";
            continue;
        }
        cell += ch;
    }

    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    return rows;
}

function rowsToObjects<T extends object>(text: string): T[] {
    const rows = parseCsv(text.replace(/^\uFEFF/, ""));
    const header = rows.shift()?.map((item) => item.trim()) ?? [];
    if (header.length === 0) return [];
    return rows.map((row) => {
        const object: Record<string, string> = {};
        for (let i = 0; i < header.length; i++) {
            object[header[i]!] = String(row[i] ?? "").trim();
        }
        return object as T;
    });
}

function standardsDirCandidates(): string[] {
    const candidates = [
        process.env.PATENT_TRANSLATION_STANDARDS_DIR,
        path.resolve(process.cwd(), "data/translation-standards"),
        path.resolve(process.cwd(), "../../../data/translation-standards"),
        path.resolve(__dirname, "../../../../../../data/translation-standards"),
    ].filter((value): value is string => Boolean(value));
    return Array.from(new Set(candidates));
}

function resolveStandardsDir(): string | null {
    for (const candidate of standardsDirCandidates()) {
        if (
            fs.existsSync(path.join(candidate, FIXED_TERMS_FILE)) &&
            fs.existsSync(path.join(candidate, CONDITIONAL_RULES_FILE)) &&
            fs.existsSync(path.join(candidate, PROMPT_RULES_FILE))
        ) {
            return candidate;
        }
    }
    return null;
}

function loadStandards(): PatentStandardsBundle {
    if (cachedStandards) return cachedStandards;

    const standardsDir = resolveStandardsDir();
    if (!standardsDir) {
        cachedStandards = { fixedTerms: [], conditionalRules: [], promptRules: [] };
        return cachedStandards;
    }

    cachedStandards = {
        fixedTerms: rowsToObjects<PatentFixedTerm>(fs.readFileSync(path.join(standardsDir, FIXED_TERMS_FILE), "utf8")),
        conditionalRules: rowsToObjects<PatentConditionalTermRule>(fs.readFileSync(path.join(standardsDir, CONDITIONAL_RULES_FILE), "utf8")),
        promptRules: rowsToObjects<PatentPromptRule>(fs.readFileSync(path.join(standardsDir, PROMPT_RULES_FILE), "utf8")),
    };
    return cachedStandards;
}

function sourceContainsTerm(sourceText: string, term: string): boolean {
    const value = term.trim();
    if (!value) return false;
    if (!/[A-Za-z0-9]/.test(value)) return sourceText.includes(value);

    const source = sourceText.toLowerCase();
    const needle = value.toLowerCase();
    let cursor = 0;
    while (cursor < source.length) {
        const index = source.indexOf(needle, cursor);
        if (index < 0) return false;
        const before = index > 0 ? sourceText[index - 1] : "";
        const after = index + value.length < sourceText.length ? sourceText[index + value.length] : "";
        if (!/[A-Za-z0-9]/.test(before || "") && !/[A-Za-z0-9]/.test(after || "")) return true;
        cursor = index + 1;
    }
    return false;
}

function priorityRank(priority: string): number {
    const normalized = priority.toLowerCase();
    if (normalized === "high") return 0;
    if (normalized === "medium") return 1;
    return 2;
}

function isChineseEnglishDirection(sourceLanguage: SupportedTranslationLanguage, targetLanguage: SupportedTranslationLanguage): boolean {
    return (sourceLanguage === "zh" && targetLanguage === "en") || (sourceLanguage === "en" && targetLanguage === "zh");
}

function sourceTermFor(row: PatentFixedTerm, sourceLanguage: SupportedTranslationLanguage): string {
    return sourceLanguage === "zh" ? row.zh : row.en;
}

function targetTermFor(row: PatentFixedTerm, targetLanguage: SupportedTranslationLanguage): string {
    return targetLanguage === "en" ? row.en : row.zh;
}

function detectRuleScopes(sourceText: string): Set<string> {
    const scopes = new Set<string>(["full_document", "general", "terminology"]);
    const lower = sourceText.toLowerCase();

    if (/权利要求|其特征在于|claim\s*\d+|claims?|comprising|wherein/i.test(sourceText) || /(^|\n)\s*\d+[.、]\s*(一种|根据|如权利要求)/.test(sourceText)) {
        scopes.add("claims");
    }
    if (/说明书|技术领域|背景技术|具体实施方式|实施例|description|specification|embodiment/i.test(sourceText)) {
        scopes.add("specification");
    }
    if (/摘要|abstract/i.test(sourceText)) {
        scopes.add("abstract");
    }
    if (/附图|图\s*\d+|fig\.?\s*\d+|reference sign|reference numeral/i.test(sourceText)) {
        scopes.add("drawings");
        scopes.add("drawings_specification");
        scopes.add("abstract_drawings");
    }
    if (/公式|化学式|方程式|formula|equation/i.test(sourceText)) {
        scopes.add("formula");
    }
    if (/二氧化碳|氧化|化合物|组合物|聚合物|chemical|compound|composition|polymer/i.test(sourceText)) {
        scopes.add("chemical");
    }
    if (/基因|核酸|药物|治疗|医药|gene|nucleic|pharmaceutical|therapeutic/i.test(sourceText)) {
        scopes.add("medical");
    }
    if (/电路|通信|终端|网络|无线|处理器|服务器|processor|server|communication|circuit|terminal|network/i.test(sourceText)) {
        scopes.add("electrical_communication");
    }
    if (lower.includes("method") || sourceText.includes("方法")) {
        scopes.add("claims_specification");
    }

    return scopes;
}

function scopeApplies(scope: string, scopes: Set<string>): boolean {
    const normalized = String(scope || "full_document").trim();
    if (!normalized || normalized === "full_document" || normalized === "general") return true;
    return normalized.split(/[;,/]+/).map((item) => item.trim()).filter(Boolean).some((item) => scopes.has(item));
}

function selectFixedTerms(
    sourceText: string,
    sourceLanguage: SupportedTranslationLanguage,
    targetLanguage: SupportedTranslationLanguage
): string[] {
    if (!isChineseEnglishDirection(sourceLanguage, targetLanguage)) return [];

    const { fixedTerms } = loadStandards();
    const seen = new Set<string>();
    const selected: Array<PatentFixedTerm & { sourceTerm: string; targetTerm: string }> = [];

    for (const term of fixedTerms) {
        const sourceTerm = sourceTermFor(term, sourceLanguage);
        const targetTerm = targetTermFor(term, targetLanguage);
        if (!sourceTerm || !targetTerm || sourceTerm === targetTerm) continue;
        if (!sourceContainsTerm(sourceText, sourceTerm)) continue;

        const key = sourceTerm + "\u0000" + targetTerm;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...term, sourceTerm, targetTerm });
    }

    return selected
        .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || b.sourceTerm.length - a.sourceTerm.length)
        .slice(0, MAX_FIXED_TERMS)
        .map((term) => {
            const meta = [term.scope, term.note].filter(Boolean).join("; ");
            const avoid = term.forbidden ? " Avoid: " + term.forbidden + "." : "";
            return "- " + term.sourceTerm + " => " + term.targetTerm + avoid + (meta ? " (" + meta + ")" : "");
        });
}

function selectConditionalRules(
    sourceText: string,
    sourceLanguage: SupportedTranslationLanguage,
    targetLanguage: SupportedTranslationLanguage
): string[] {
    if (!isChineseEnglishDirection(sourceLanguage, targetLanguage)) return [];

    const { conditionalRules } = loadStandards();
    const scopes = detectRuleScopes(sourceText);
    const seen = new Set<string>();
    const selected: Array<PatentConditionalTermRule & { sourceTerm: string; targetTerm: string }> = [];

    for (const rule of conditionalRules) {
        const sourceTerm = sourceTermFor(rule, sourceLanguage);
        const targetTerm = targetTermFor(rule, targetLanguage);
        if (!sourceTerm || !targetTerm || sourceTerm === targetTerm) continue;
        if (!sourceContainsTerm(sourceText, sourceTerm)) continue;

        const key = sourceTerm + "\u0000" + targetTerm + "\u0000" + rule.scope;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...rule, sourceTerm, targetTerm });
    }

    return selected
        .sort((a, b) => {
            const scopeBias = Number(scopeApplies(a.scope, scopes) ? 0 : 1) - Number(scopeApplies(b.scope, scopes) ? 0 : 1);
            return scopeBias || priorityRank(a.priority) - priorityRank(b.priority) || b.sourceTerm.length - a.sourceTerm.length;
        })
        .slice(0, MAX_CONDITIONAL_RULES)
        .map((rule) => {
            const scopeText = rule.scope ? "Scope: " + rule.scope + ". " : "";
            const avoid = rule.forbidden ? " Avoid: " + rule.forbidden + "." : "";
            const note = rule.note ? " Note: " + rule.note + "." : "";
            return "- " + scopeText + rule.sourceTerm + " may be translated as " + rule.targetTerm + " only when this scope/context fits." + avoid + note;
        });
}

function selectPromptRules(sourceText: string): string[] {
    const { promptRules } = loadStandards();
    const scopes = detectRuleScopes(sourceText);
    const seen = new Set<string>();

    return promptRules
        .filter((rule) => rule.requirement && scopeApplies(rule.scope, scopes))
        .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority))
        .filter((rule) => {
            const key = rule.requirement;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, MAX_PROMPT_RULES)
        .map((rule) => {
            const preferred = rule.preferred ? " Preferred: " + rule.preferred + "." : "";
            const avoid = rule.avoid ? " Avoid: " + rule.avoid + "." : "";
            return "- [" + rule.rule_id + "] " + rule.requirement + preferred + avoid;
        });
}

export function buildPatentTranslationStandardGuidance(
    batchSegments: TranslationSegment[],
    sourceLanguage: SupportedTranslationLanguage,
    targetLanguage: SupportedTranslationLanguage
): string {
    const sourceText = batchSegments.map((segment) => segment.source).join("\n");
    if (!sourceText.trim() || !isChineseEnglishDirection(sourceLanguage, targetLanguage)) return "";

    const fixedTerms = selectFixedTerms(sourceText, sourceLanguage, targetLanguage);
    const conditionalRules = selectConditionalRules(sourceText, sourceLanguage, targetLanguage);
    const promptRules = selectPromptRules(sourceText);

    const sections: string[] = [];
    if (fixedTerms.length > 0) {
        sections.push([
            "[SYSTEM PATENT FIXED TERMINOLOGY]",
            "These are stable patent terminology mappings from the built-in patent translation standard. Apply them when the source term appears. User-confirmed terminology has higher priority if it conflicts.",
            ...fixedTerms,
        ].join("\n"));
    }
    if (conditionalRules.length > 0) {
        sections.push([
            "[SYSTEM PATENT CONDITIONAL TERMINOLOGY RULES]",
            "These are not fixed glossary replacements. First identify whether the segment is a claim, abstract, specification, drawing description, or general technical text; then apply only the matching legal/technical wording rule.",
            ...conditionalRules,
        ].join("\n"));
    }
    if (promptRules.length > 0) {
        sections.push([
            "[SYSTEM PATENT TRANSLATION RULES]",
            "Follow these patent translation rules for this batch. They summarize non-terminology requirements from the patent translation standards.",
            ...promptRules,
        ].join("\n"));
    }

    return sections.join("\n\n");
}

export function resetPatentTranslationStandardsCacheForTests() {
    cachedStandards = null;
}
