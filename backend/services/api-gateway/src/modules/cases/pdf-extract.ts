/**
 * PDF text extraction utility using pdfjs-dist (legacy Node.js build).
 * Replaces the unreliable pdf-parse v2 require() pattern.
 */

let _pdfjsLib: any = null;

async function getPdfjsLib() {
    if (!_pdfjsLib) {
        // Dynamic import so the module is loaded once and cached
        _pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    }
    return _pdfjsLib;
}

/**
 * Extract all text from a PDF buffer.
 * Returns empty string on any failure (caller decides how to handle).
 */
export async function extractPdfText(buffer: Buffer): Promise<string> {
    try {
        const pdfjsLib = await getPdfjsLib();

        const uint8 = new Uint8Array(buffer);
        const loadingTask = pdfjsLib.getDocument({ data: uint8 });
        const pdf = await loadingTask.promise;

        const pageTexts: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            const pageStr = content.items
                .map((item: any) => item.str ?? '')
                .join(' ');
            pageTexts.push(pageStr);
        }
        return pageTexts.join('\n');
    } catch (err) {
        console.warn('[pdf-extract] Failed to extract PDF text:', (err as Error).message);
        return '';
    }
}
