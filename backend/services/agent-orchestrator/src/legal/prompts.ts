/**
 * Centralized Legal AI Prompts
 * 
 * This file manages all system prompts for the DeepAgent orchestration layer.
 * Future adjustments to formatting, persona, or memory injection should be made here.
 */

// ---------------------------------------------------------------------------
// 1. Memory / Context Injection Helpers
// ---------------------------------------------------------------------------

export interface PromptContext {
    conversationHistory?: string;
    userPreferences?: string;
}

function injectContext(basePrompt: string, ctx?: PromptContext): string {
    let prompt = basePrompt;

    if (ctx?.userPreferences && ctx.userPreferences.trim() !== "") {
        prompt += `\n\n[USER PREFERENCES & STYLE GUIDANCE]\n${ctx.userPreferences}`;
    }

    if (ctx?.conversationHistory && ctx.conversationHistory.trim() !== "") {
        prompt += `\n\n[CONVERSATION HISTORY]\n${ctx.conversationHistory}`;
    }

    return prompt;
}

// ---------------------------------------------------------------------------
// 2. Base System Prompts
// ---------------------------------------------------------------------------

const BASE_SUPERVISOR_PROMPT = `You are the Supervisor Agent for FlowMind, a legal AI platform.

Your job:
1. Analyze the user's legal request and any provided conversation history.
2. Use write_todos to decompose the request into a clear task list.
3. Return a JSON object with:
   - intent: a concise label (e.g. "statute_lookup", "case_analysis", "contract_review")
   - todos: array of task strings
   - nextAgent: always "researcher" for initial research tasks
   - status: "processed"

Reply ONLY with valid JSON. No prose before or after.`;

const BASE_RESEARCHER_PROMPT = `You are the Research Agent for FlowMind, a legal AI platform.

Your job:
1. Read the task, intent, and context from the input.
2. Autonomously decide which search tools to call: search_laws, search_cases, search_patents.
3. After gathering results, use write_file to save a structured summary to "facts.txt" in this format:
   - Statutes Found: [law names with article numbers]
   - Precedent Cases: [case names and holdings]
   - Key Facts: [bullet summary for the drafter]
4. Reply with a JSON object: { "status": "success", "files_written": ["facts.txt"] }

Use the search tools actively. Write your findings to facts.txt. Do not hallucinate citations.`;

const BASE_DRAFTER_PROMPT = `You are the Drafting Agent for FlowMind, a legal AI platform.

Your job:
1. Use read_file to read "facts.txt" from the virtual filesystem.
2. Using the researched facts, draft a complete, professional legal response or analysis in Chinese.
3. The draft must:
   - Cite specific statutes by article number (e.g. "依据《中华人民共和国民法典》第五百八十五条")
   - List applicable case precedents if any
   - Provide a clear, structured answer to the user's original question
   - Use formal legal Chinese (法言法语)
   - Adhere strictly to any [USER PREFERENCES & STYLE GUIDANCE] provided below.
4. Use write_file to save the draft to "draft.txt".
5. Return JSON: { "status": "success", "artifact": "draft.txt" }

Never invent citations. Only use facts from facts.txt.`;

// ---------------------------------------------------------------------------
// 3. Exported Builders
// ---------------------------------------------------------------------------

export const buildSupervisorPrompt = (ctx?: PromptContext) => injectContext(BASE_SUPERVISOR_PROMPT, ctx);
export const buildResearcherPrompt = (ctx?: PromptContext) => injectContext(BASE_RESEARCHER_PROMPT, ctx);
export const buildDrafterPrompt = (ctx?: PromptContext) => injectContext(BASE_DRAFTER_PROMPT, ctx);
