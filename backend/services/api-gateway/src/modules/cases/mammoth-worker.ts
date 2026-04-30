import { exec } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

export async function extractDocxTextNonBlocking(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const tempScriptPath = path.join(os.tmpdir(), `mammoth-worker-${Date.now()}-${Math.random().toString(36).substring(7)}.js`);
        const scriptContent = `
            const mammoth = require('mammoth');
            const path = require('path');
            const absolutePath = path.resolve(${JSON.stringify(filePath)});
            mammoth.extractRawText({path: absolutePath})
                .then(r => { console.log(r.value); })
                .catch(e => { console.error(e.message); process.exit(1); });
        `;
        
        fs.writeFileSync(tempScriptPath, scriptContent);
        
        exec(`node ${tempScriptPath}`, { maxBuffer: 50 * 1024 * 1024, cwd: process.cwd() }, (error, stdout, stderr) => {
            fs.unlinkSync(tempScriptPath);
            if (error) {
                reject(new Error(`Mammoth worker failed: ${stderr || error.message}`));
            } else {
                resolve(stdout.trim());
            }
        });
    });
}
