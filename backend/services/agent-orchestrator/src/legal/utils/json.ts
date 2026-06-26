import { jsonrepair } from 'jsonrepair';

export function parseJsonObject(raw: unknown): any {
    if (typeof raw !== "string") return null;
    
    const checkObj = (val: any) => (val !== null && typeof val === "object" && !Array.isArray(val) ? val : null);

    // 尝试直接解析
    try {
        return checkObj(JSON.parse(raw));
    } catch {
        // 第一重兜底：尝试正则截取大括号后再解析
        const match = raw.match(/\{[\s\S]*\}/);
        const targetString = match ? match[0] : raw;
        
        // 第二重兜底：使用 jsonrepair 修复（未转义引号、多余逗号、注释等）
        try {
            const repaired = jsonrepair(targetString);
            return checkObj(JSON.parse(repaired));
        } catch (err) {
            console.warn(`[jsonrepair] Failed to repair JSON. Error: ${err}`);
            return null;
        }
    }
}
