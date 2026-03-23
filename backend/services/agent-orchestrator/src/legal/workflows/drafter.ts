import { DeepAgent } from "../base-agent";
import { read_file, write_file, execute_sandbox, list_files } from "../tools";
import { FilesystemMiddleware } from "../middleware/filesystem";
import { globalVFS } from "../middleware/filesystem";

export const draftingAgent = new DeepAgent(
    "drafter",
    [new FilesystemMiddleware()],
    [read_file, write_file, list_files, execute_sandbox]
);

const DRAFTER_SYSTEM_PROMPT = `You are the Drafting Agent for FlowMind, a legal AI platform.

Your job:
1. Use read_file to read "facts.txt" from the virtual filesystem.
2. Using the researched facts, draft a complete, professional legal response or analysis in Chinese.
3. The draft must:
   - Cite specific statutes by article number (e.g. "依据《中华人民共和国民法典》第五百八十五条")
   - List applicable case precedents if any
   - Provide a clear, structured answer to the user's original question
   - Use formal legal Chinese (法言法语)
4. Use write_file to save the draft to "draft.txt".
5. Return JSON: { "status": "success", "artifact": "draft.txt" }

Never invent citations. Only use facts from facts.txt.`;

export async function runDrafter(contextId: string) {
    const context = {
        threadId: contextId,
        workspaceId: "default",
        agentId: "drafter",
    };

    console.log(`[Drafter] Reading VFS and drafting legal output...`);

    const result = await draftingAgent.run(context, { action: "draft_document" }, {
        model: "legal-drafting",
        systemPrompt: DRAFTER_SYSTEM_PROMPT,
        maxIterations: 6,
    });

    // Read the final draft from VFS for the caller to use
    const draftContent = globalVFS.read("draft.txt") ?? result.content ?? "";

    return {
        status: "success",
        artifact: "draft.txt",
        content: draftContent,
        iterations: result.iterations,
    };
}
