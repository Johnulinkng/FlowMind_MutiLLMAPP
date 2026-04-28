import { Tool } from "./index";
import { globalVFS } from "../middleware/filesystem";

export const generate_oa_reply: Tool = {
    name: "generate_oa_reply",
    description: "Reads a patent case's Office Action opinions from the database and drafts a formal reply. Produces TWO documents: opinion_response.txt (意见陈述书) and claims_amendment.txt (权利要求修改稿). Outputs both to the Virtual File System.",
    execute: async (args) => {
        const caseId = args.caseId;
        const strategy = args.strategy || "argue";

        if (!caseId) {
            return { error: "caseId is required" };
        }

        try {
            const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
            
            // Fetch OA opinions from the API gateway
            let opinions = [];
            try {
                const response = await fetch(`${API_GATEWAY_URL}/api/v1/cases/${caseId}/oa-opinions`);
                if (response.ok) {
                    const data = await response.json();
                    opinions = data.opinions || [];
                } else {
                    console.log(`[Tool: generate_oa_reply] Could not fetch real opinions from DB, falling back to context-only mode.`);
                    opinions = [];
                }
            } catch (err) {
                opinions = [];
            }

            const opinionText = opinions.length > 0
                ? opinions.map((o: any, i: number) => 
                    `Issue ${i + 1}: [${o.opinionType}] Claims ${o.claimNo} - ${o.coreIssue}`
                  ).join("\n")
                : "(No pre-extracted opinions — agent should analyze from attached documents directly)";

            // Write opinion_response.txt (意见陈述书)
            const opinionDraft = `
# 意见陈述书

## 案件信息
- 案件编号: ${caseId}
- 答复策略: ${strategy === "argue" ? "纯论述答辩" : strategy === "narrow" ? "缩限修改" : strategy === "combination" ? "组合策略" : strategy}

## 审查意见摘要
${opinionText}

## 正式答复

尊敬的审查员：

申请人已仔细研读贵局发出的审查意见通知书，现依据${strategy === "argue" ? "纯论述" : "修改并论述"}策略，提出如下答复意见：

${opinions.map((o: any, i: number) => 
`### 关于第${i + 1}项意见（${o.opinionType}，涉及权利要求${o.claimNo}）

审查员指出：${o.coreIssue}

申请人认为：[此处由 Agent 在对话上下文中基于完整文档内容自主生成详细的技术论述]

`).join("\n")}

综上所述，申请人认为本申请的权利要求具备新颖性和创造性，恳请审查员予以核准授权。

此致

代理人签名：___________
日期：___________
            `.trim();

            globalVFS.write("opinion_response.txt", opinionDraft);

            // Write claims_amendment.txt (权利要求修改稿)
            const claimsDraft = `
# 权利要求书（修改稿）

> 修改策略: ${strategy === "argue" ? "不修改（纯论述）" : strategy === "narrow" ? "缩限修改" : "组合修改"}
> 修改依据: 原说明书第 [X] 段

${strategy === "argue" 
    ? "（纯论述策略：权利要求不做修改，维持原文）"
    : `## 独立权利要求 1（修改后）

[此处由 Agent 在对话上下文中基于用户指示和完整文档自主生成修改后的权利要求文本]

## 从属权利要求 2-N（适应性修改）

[根据独立权利要求的修改进行相应调整]`
}
            `.trim();

            globalVFS.write("claims_amendment.txt", claimsDraft);

            return { 
                status: "success", 
                message: "Draft generated successfully with dual documents.", 
                files: ["opinion_response.txt", "claims_amendment.txt"],
                strategy,
                opinions_analyzed: opinions.length 
            };

        } catch (error: any) {
            return { error: `Failed to generate OA reply: ${error.message}` };
        }
    }
};
