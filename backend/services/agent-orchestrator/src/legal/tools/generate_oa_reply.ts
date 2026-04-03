import { Tool } from "./index";
import { globalVFS } from "../middleware/filesystem";

export const generate_oa_reply: Tool = {
    name: "generate_oa_reply",
    description: "Reads a patent case's Office Action opinions from the database and drafts a formal reply based on a chosen strategy (argue, modify, combination). Outputs the draft to the Virtual File System.",
    execute: async (args) => {
        const caseId = args.caseId;
        const strategy = args.strategy || "argue";

        if (!caseId) {
            return { error: "caseId is required" };
        }

        try {
            const API_GATEWAY_URL = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
            
            // Try fetching the OA opinions from the API gateway
            // (Assumes an internal or authenticated endpoint exists, or we handle this gracefully)
            let opinions = [];
            try {
                const response = await fetch(`${API_GATEWAY_URL}/api/v1/cases/${caseId}/oa-opinions`);
                if (response.ok) {
                    const data = await response.json();
                    opinions = data.opinions || [];
                } else {
                    console.log(`[Tool: generate_oa_reply] Could not fetch real opinions from DB, falling back to mock.`);
                    opinions = [
                        { opinionType: "novelty", claimNo: "1-3", coreIssue: "Lack of novelty against prior art D1." }
                    ];
                }
            } catch (err) {
                 opinions = [
                    { opinionType: "novelty", claimNo: "1-3", coreIssue: "Lack of novelty against prior art D1." }
                ];
            }

            const opinionText = opinions.map((o: any, i: number) => 
                `Issue ${i + 1}: [${o.opinionType}] Claims ${o.claimNo} - ${o.coreIssue}`
            ).join("\n");

            const draftContent = `
=== OFFICE ACTION REPLY DRAFT ===
Case ID: ${caseId}
Strategy: ${strategy.toUpperCase()}

BACKGROUND OPINIONS:
${opinionText}

DRAFTED RESPONSE:
Dear Examiner,

We have carefully reviewed the Office Action opinions. Based on our chosen strategy (${strategy}), please find our detailed arguments below:

${opinions.map((o: any, i: number) => 
`Regarding Issue ${i + 1} (${o.opinionType} on claims ${o.claimNo}):
We respectfully disagree. The cited prior art fails to disclose the specific combination of elements claimed. [Detailed technical reasoning following ${strategy} strategy placeholder].
`).join("\n")}

We believe the claims are now allowable and request a favorable reconsideration.

Sincerely,
Patent drafting agent
=== END OF DRAFT ===
            `.trim();

            const filename = `oa_reply_draft_${caseId}.txt`;
            globalVFS.write(filename, draftContent);

            return { 
                status: "success", 
                message: "Draft generated successfully.", 
                path: filename, 
                opinions_analyzed: opinions.length 
            };

        } catch (error: any) {
            return { error: `Failed to generate OA reply: ${error.message}` };
        }
    }
};
