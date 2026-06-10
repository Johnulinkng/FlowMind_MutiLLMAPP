import fs from 'fs';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const buffer = fs.readFileSync('2016111495806-第三次审查意见通知书.PDF');
const uint8 = new Uint8Array(buffer);
const loadingTask = pdfjsLib.getDocument({ data: uint8 });
const pdf = await loadingTask.promise;

console.log("Total pages:", pdf.numPages);
for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageStr = content.items.map(item => item.str ?? '').join(' ');
    console.log(`Page ${i} text length:`, pageStr.trim().length);
    if (pageStr.trim().length > 0) {
        console.log(`Page ${i} snippet:`, pageStr.slice(0, 100));
    }
}
