"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ParserRouter = void 0;
const path = require("node:path");
function normalizeExt(filenameOrExt) {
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
class ParserRouter {
    static resolve(filenameOrExt, parseMode) {
        const ext = normalizeExt(filenameOrExt);
        if (parseMode === "exact") {
            return this.resolveExact(ext);
        }
        return this.resolveDefault(ext);
    }
    static resolveDefault(ext) {
        if (ext === ".txt" || ext === ".md" || ext === ".csv")
            return "read_text";
        if (ext === ".docx")
            return "docx_mammoth";
        if (ext === ".doc")
            return "doc_mammoth_or_ocr";
        if (ext === ".pdf")
            return "pdf_ocr";
        if (IMAGE_EXTENSIONS.has(ext))
            return "image_ocr";
        if (ext === ".xml")
            return "xml_native";
        return "unsupported";
    }
    static resolveExact(ext) {
        if (ext === ".txt" || ext === ".md" || ext === ".csv")
            return "read_text";
        if (ext === ".xml")
            return "xml_native";
        if (ext === ".doc" || ext === ".docx")
            return "doc_or_docx_to_pdf_paged_ocr";
        if (ext === ".pdf")
            return "pdf_paged_ocr";
        if (IMAGE_EXTENSIONS.has(ext))
            return "image_ocr";
        if (OCR_COMPATIBLE_BINARY_EXTENSIONS.has(ext))
            return "binary_ocr";
        return "binary_ocr";
    }
}
exports.ParserRouter = ParserRouter;
