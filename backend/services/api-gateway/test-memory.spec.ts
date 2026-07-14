import test = require("node:test");
import assert = require("node:assert");
import { MemoryService } from "./src/modules/cases/memory.service";

test("MemoryService: extractUserPreferences merges and stores preferences", async (t) => {
    let savedPrefs = "";
    let promptedContent = "";

    // Mock CasesService
    const mockCasesService = {
        getMessages: async (sessionId: string) => [
            { role: "user", content: "Write a summary" },
            { role: "assistant", content: "Here is the summary." },
            { role: "user", content: "Please always use bullet points in the future." },
            { role: "assistant", content: "Understood." }
        ],
        getUserPreferences: async (userId: string) => ({ preferences: "- Prefers concise answers" }),
        updateUserPreferences: async (userId: string, prefs: string) => {
            savedPrefs = prefs;
        }
    };

    // Mock AgentClientService
    const mockAgentClientService = {
        extractUserPreferences: async (lawyerId: string, conversation: string, existingPrefs: string) => {
            promptedContent = `${existingPrefs}\n\n${conversation}`;
            return "- Prefers concise answers\n- Prefers bullet points";
        }
    };

    const memoryService = new MemoryService(
        mockAgentClientService as any,
        mockCasesService as any
    );

    await t.test("extracts and merges preferences properly", async () => {
        await memoryService.extractUserPreferences("user_123", "session_abc");
        
        // Assert that the agent was prompted with the existing preferences
        assert.ok(promptedContent.includes("- Prefers concise answers"), "Prompt must include the old preferences string");
        assert.ok(promptedContent.includes("always use bullet points"), "Prompt must include the chat history");
        
        // Assert that the final result was saved back to the DB
        assert.strictEqual(savedPrefs, "- Prefers concise answers\n- Prefers bullet points");
    });
});
