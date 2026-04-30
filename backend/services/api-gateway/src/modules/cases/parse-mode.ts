export type ParseMode = "default" | "exact";

export type ParseStatus = "pending" | "processing" | "completed" | "failed";

export type ParseStatusByMode = Partial<Record<ParseMode, ParseStatus>>;
export type ParseErrorByMode = Partial<Record<ParseMode, string>>;

export function normalizeParseMode(input?: string | null): ParseMode {
    return input === "exact" ? "exact" : "default";
}
