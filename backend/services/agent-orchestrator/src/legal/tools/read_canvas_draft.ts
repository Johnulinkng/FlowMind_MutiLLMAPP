import type { Tool } from "./index";
import { globalVFS } from "../middleware/filesystem";

export const read_canvas_draft: Tool = {
    name: "read_canvas_draft",
    description: "Reads the current draft of the Opinion Statement (opinion_response.txt) and Claims Amendment (claims_amendment.txt) from the canvas virtual workspace. Use only when canvas content is not present in context, or when a fresh re-read after mid-session edits is required.",
    execute: async (_args) => {
        const opinion = globalVFS.read("opinion_response.txt") || "";
        const claims = globalVFS.read("claims_amendment.txt") || "";
        return {
            opinionResponse: opinion || "No Opinion Statement draft exists yet.",
            claimsAmendment: claims || "No Claims Amendment draft exists yet."
        };
    }
};
