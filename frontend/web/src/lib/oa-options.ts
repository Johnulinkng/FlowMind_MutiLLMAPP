export type ParsedOaOption = {
  id: string;
  label: string;
  description: string;
  risk: string;
  prompt: string;
};

export type ParsedOaOptions = {
  question: string;
  options: ParsedOaOption[];
};

export type ParsedOaSelectedOption = {
  question: string;
  selectedOption: ParsedOaOption;
};

export const OA_OPTIONS_BLOCK_REGEX = /```json\s*:\s*oa_options\s*\n([\s\S]*?)\n?\s*```/i;
export const OA_OPTIONS_MARKER_REGEX = /```json\s*:\s*oa_options/i;
export const OA_SELECTED_OPTION_BLOCK_REGEX = /```json\s*:\s*oa_selected_option\s*\n([\s\S]*?)\n?\s*```/i;

function repairLooseStringQuotes(raw: string): string {
  let repaired = "";
  let insideString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]!;

    if (escaped) {
      repaired += char;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      repaired += char;
      escaped = insideString;
      continue;
    }

    if (char !== "\"") {
      repaired += char;
      continue;
    }

    if (!insideString) {
      insideString = true;
      repaired += char;
      continue;
    }

    let j = i + 1;
    while (j < raw.length && /\s/.test(raw[j]!)) j += 1;
    const next = raw[j] || "";
    const isClosingQuote = next === ":" || next === "," || next === "}" || next === "]";

    if (isClosingQuote) {
      insideString = false;
      repaired += char;
    } else {
      repaired += "\\\"";
    }
  }

  return repaired;
}

export function parseOaOptionsJson(raw: string): ParsedOaOptions | null {
  const candidates = [raw, repairLooseStringQuotes(raw)];

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (typeof parsed?.question === "string" && Array.isArray(parsed?.options)) {
        const options = parsed.options
          .map((option: any, index: number) => ({
            id: String(option?.id || `option_${index + 1}`),
            label: String(option?.label || option?.id || `方案 ${index + 1}`),
            description: String(option?.description || ""),
            risk: String(option?.risk || ""),
            prompt: String(option?.prompt || option?.description || ""),
          }))
          .filter((option: ParsedOaOption) => option.label && option.prompt);

        if (options.length > 0) {
          return {
            question: parsed.question,
            options,
          };
        }
      }
    } catch {
      // Try the next, more tolerant candidate.
    }
  }

  return null;
}

export function parseOaSelectedOptionJson(raw: string): ParsedOaSelectedOption | null {
  const candidates = [raw, repairLooseStringQuotes(raw)];

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const selected = parsed?.selectedOption;
      if (typeof parsed?.question === "string" && selected && typeof selected === "object") {
        const option = {
          id: String(selected?.id || "selected_option"),
          label: String(selected?.label || selected?.id || "已选择策略"),
          description: String(selected?.description || ""),
          risk: String(selected?.risk || ""),
          prompt: String(selected?.prompt || selected?.description || ""),
        };

        if (option.label && option.prompt) {
          return {
            question: parsed.question,
            selectedOption: option,
          };
        }
      }
    } catch {
      // Try the repaired candidate.
    }
  }

  return null;
}

export function extractOaOptionsFromText(text: string): { cleanText: string; options: ParsedOaOptions | null } {
  const match = text.match(OA_OPTIONS_BLOCK_REGEX);
  if (!match) return { cleanText: text, options: null };

  const options = parseOaOptionsJson(match[1] ?? "");
  if (!options) return { cleanText: text, options: null };

  return {
    cleanText: text.replace(OA_OPTIONS_BLOCK_REGEX, "").trim(),
    options,
  };
}

export function extractOaSelectedOptionFromText(text: string): ParsedOaSelectedOption | null {
  const match = text.match(OA_SELECTED_OPTION_BLOCK_REGEX);
  if (!match) return null;
  return parseOaSelectedOptionJson(match[1] ?? "");
}
