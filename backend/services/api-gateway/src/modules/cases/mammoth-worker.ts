import { exec } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

export async function extractDocxTextNonBlocking(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const tempScriptPath = path.join(os.tmpdir(), `mammoth-worker-${Date.now()}-${Math.random().toString(36).substring(7)}.js`);
        const scriptContent = `
            const mammoth = require('mammoth');
            mammoth.extractRawText({path: ${JSON.stringify(filePath)}})
                .then(r => { console.log(r.value); process.exit(0); })
                .catch(e => { console.error(e.message); process.exit(1); });
        `;
        
        fs.writeFileSync(tempScriptPath, scriptContent);
        
        exec(`node ${tempScriptPath}`, { maxBuffer: 50 * 1024 * 1024 }, (error, stdout, stderr) => {
            fs.unlinkSync(tempScriptPath);
            if (error) {
                reject(new Error(`Mammoth worker failed: ${stderr || error.message}`));
            } else {
                resolve(stdout.trim());
            }
        });
    });
}
