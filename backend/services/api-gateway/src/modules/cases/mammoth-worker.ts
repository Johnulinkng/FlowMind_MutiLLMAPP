import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { createRequire } from "module";

const requireFromHere = createRequire(__filename);
const mammothModulePath = requireFromHere.resolve("mammoth");

export async function extractDocxTextNonBlocking(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const tempScriptPath = path.join(os.tmpdir(), `mammoth-worker-${Date.now()}-${Math.random().toString(36).substring(7)}.js`);
        const scriptContent = `
            const mammoth = require(${JSON.stringify(mammothModulePath)});
            const path = require('path');
            const absolutePath = path.resolve(${JSON.stringify(filePath)});
            mammoth.extractRawText({path: absolutePath})
                .then(r => { console.log(r.value); })
                .catch(e => { console.error(e.message); process.exit(1); });
        `;
        
        fs.writeFileSync(tempScriptPath, scriptContent);
        
        execFile(process.execPath, [tempScriptPath], { maxBuffer: 50 * 1024 * 1024, cwd: process.cwd(), windowsHide: true }, (error, stdout, stderr) => {
            try {
                fs.unlinkSync(tempScriptPath);
            } catch { }
            if (error) {
                reject(new Error(`Mammoth worker failed: ${stderr || error.message}`));
            } else {
                resolve(stdout.trim());
            }
        });
    });
}
