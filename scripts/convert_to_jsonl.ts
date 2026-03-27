import * as fs from 'fs';
import * as path from 'path';

const dir = path.join(process.cwd(), 'data/Chinese-Laws');
const outFile = path.join(process.cwd(), 'data/Chinese-Laws.jsonl');

if (fs.existsSync(outFile)) {
    fs.unlinkSync(outFile);
}

const files = fs.readdirSync(dir).filter(f => f.endsWith('.txt'));
const out = fs.createWriteStream(outFile);

let count = 0;
for (const file of files) {
    const content = fs.readFileSync(path.join(dir, file), 'utf-8');
    const lines = content.split('\n').map(l => l.trim()).filter(l => l.length > 10);

    // Simple window chunking or just line-by-line
    // Since law documents are structured by articles, each line is usually a standalone article or section
    for (const line of lines) {
        const obj = {
            source: 'Chinese-Laws',
            title: file.replace('.txt', ''),
            text: line
        };
        out.write(JSON.stringify(obj) + '\n');
        count++;
    }
}
out.close();
console.log(`Converted ${files.length} files into ${count} JSONL lines -> ${outFile}`);
