import * as path from "node:path";

import type { ParseMode } from "./parse-mode";

export type ParseStrategy =
    | "read_text"
    | "docx_mammoth"
    | "doc_mammoth_or_ocr"
    | "pdf_ocr"
    | "image_ocr"
    | "xml_native"
    | "binary_ocr"
    | "office_native_with_graphics_ocr"
    | "pdf_paged_ocr"
    | "unsupported";

function normalizeExt(filenameOrExt: string): string {
    const ext = filenameOrExt.startsWith(".")
        ? filenameOrExt
        : path.extname(filenameOrExt);
    return ext.toLowerCase();
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tif", ".tiff"]);

const OCR_COMPATIBLE_BINARY_EXTENSIONS = new Set([
    ".pdf",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".xls",
    ".xlsx",
    ".rtf",
    ".csv",
    ".xml",
    ...IMAGE_EXTENSIONS,
]);

export class ParserRouter {
    static resolve(filenameOrExt: string, parseMode: ParseMode): ParseStrategy {
        const ext = normalizeExt(filenameOrExt);

        if (parseMode === "exact") {
            return this.resolveExact(ext);
        }
        return this.resolveDefault(ext);
    }

    private static resolveDefault(ext: string): ParseStrategy {
        if (ext === ".txt" || ext === ".md" || ext === ".csv") return "read_text";
        if (ext === ".docx") return "docx_mammoth";
        if (ext === ".doc") return "doc_mammoth_or_ocr";
        if (ext === ".pdf") return "pdf_ocr";
        if (IMAGE_EXTENSIONS.has(ext)) return "image_ocr";
        if (ext === ".xml") return "xml_native";
        return "unsupported";
    }

    private static resolveExact(ext: string): ParseStrategy {
        if (ext === ".txt" || ext === ".md" || ext === ".csv") return "read_text";
        if (ext === ".xml") return "xml_native";
        if (ext === ".doc" || ext === ".docx") return "office_native_with_graphics_ocr";
        if (ext === ".pdf") return "pdf_paged_ocr";
        if (IMAGE_EXTENSIONS.has(ext)) return "image_ocr";
        if (OCR_COMPATIBLE_BINARY_EXTENSIONS.has(ext)) return "binary_ocr";
        return "binary_ocr";
    }
}
