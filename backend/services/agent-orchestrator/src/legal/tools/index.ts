import { globalVFS } from "../middleware/filesystem";
import { searchKnowledgeBase } from "../rag/qdrant.service";
import { isOaIntent, mapOaArtifactsToDualDocs, normalizeCanvasArtifacts } from "../oa-artifacts";

export interface Tool {
    name: string;
    description: string;
    execute: (args: Record<string, any>) => Promise<any>;
}


export { translate_document } from "./translate_document";
export { draft_oa_reply } from "./draft_oa_reply";
export { propose_oa_strategies } from "./propose_oa_strategies";
export { read_document_section } from "./read_document_section";
export { read_canvas_draft } from "./read_canvas_draft";

// ---------------------------------------------------------------------------
// VFS Tools - backed by the in-memory VirtualFileSystem singleton
// ---------------------------------------------------------------------------

export const write_todos: Tool = {
    name: "write_todos",
    description: "Writes the current task TODO list to the VFS at todos.txt.",
    execute: async (args) => {
        const todos: string[] = args.todos ?? [];
        const content = todos.map((t, i) => `${i + 1}. ${t}`).join("\n");
        globalVFS.write("todos.txt", content);
        return { status: "updated", count: todos.length };
    },
};

export const read_file: Tool = {
    name: "read_file",
    description: "Reads a virtual workspace file such as facts.txt, draft.txt, opinion_response.txt, or claims_amendment.txt. Uploaded case documents are already available in the model context.",
    execute: async (args) => {
        const path: string = args.path ?? "";
        if (!path) return { error: "path is required" };

        if (path.startsWith("storage://")) {
            const parts = path.split("/");
            const docId = parts[parts.length - 1];
            try {
                const API_GATEWAY = process.env.API_GATEWAY_URL || "http://127.0.0.1:4300";
                const res = await fetch(`${API_GATEWAY}/api/v1/internal/documents/${docId}/text`);
                if (!res.ok) {
                    return { error: `Could not fetch document. API returned ${res.status}` };
                }
                const data = await res.json();
                return { path, content: data.text };
            } catch (err: any) {
                return { error: `Failed to read remote document: ${err.message}` };
            }
        }

        const content = globalVFS.read(path);
        if (content === null) return { error: `File not found in Virtual FS: ${path}` };
        return { path, content };
    },
};

export const write_file: Tool = {
    name: "write_file",
    description: "Writes content to a file in the virtual filesystem.",
    execute: async (args) => {
        const path: string = args.path ?? "";
        const content: string = args.content ?? "";
        if (!path) return { error: "path is required" };
        globalVFS.write(path, content);
        return { status: "written", path, bytes: content.length };
    },
};

export const write_canvas_artifacts: Tool = {
    name: "write_canvas_artifacts",
    description: "Writes one or more non-OA structured canvas artifacts chosen by the model, such as legal drafts, legal opinions, memos, or strategy notes. For formal patent OA reply drafting, use draft_oa_reply instead.",
    execute: async (args) => {
        const rawArtifacts = Array.isArray(args.artifacts) ? args.artifacts : [];
        const artifacts = normalizeCanvasArtifacts(rawArtifacts);
        const intent = String(args.intent || "document_drafting").trim() || "document_drafting";

        if (isOaIntent(intent)) {
            return {
                error: "Direct OA canvas artifact writing is disabled. Use draft_oa_reply for formal patent OA reply drafting.",
            };
        }

        if (artifacts.length === 0) {
            return {
                error: "At least one artifact with title and content is required.",
            };
        }

        const payload = {
            intent,
            artifacts,
        };

        globalVFS.write("canvas_artifacts.json", JSON.stringify(payload, null, 2));

        const oaIntent = isOaIntent(intent);
        const mapped = oaIntent ? mapOaArtifactsToDualDocs(artifacts) : { opinionResponse: "", claimsAmendment: "" };
        if (oaIntent) {
            // OA snapshot semantics: always overwrite both slots, including empty strings,
            // so missing docs in later writes clear stale content from earlier writes.
            globalVFS.write("opinion_response.txt", mapped.opinionResponse);
            globalVFS.write("claims_amendment.txt", mapped.claimsAmendment);
        }

        return {
            status: "written",
            artifactCount: artifacts.length,
            artifacts: artifacts.map((artifact) => ({ title: artifact.title, summary: artifact.summary })),
            mappedOaDocs: {
                opinion: Boolean(mapped.opinionResponse),
                claims: Boolean(mapped.claimsAmendment),
            },
        };
    },
};

export const list_files: Tool = {
    name: "ls",
    description: "Lists all files currently in the virtual filesystem.",
    execute: async (_args) => {
        return { files: globalVFS.list() };
    },
};

// Sandbox and sub-agent spawning remain Phase 5 infrastructure items
export const execute_sandbox: Tool = {
    name: "execute",
    description: "Executes code in a sandbox. Requires Phase 5 QuickJS deployment.",
    execute: async (_args) => {
        return { error: "Sandbox infrastructure requires Phase 5 deployment." };
    },
};

export const task_subagent: Tool = {
    name: "task",
    description: "Spawns a sub-agent. Requires Phase 5 queue system.",
    execute: async (_args) => {
        return { error: "Subagent spawning requires Phase 5 queue system." };
    },
};

// ---------------------------------------------------------------------------
// RAG Search Tools - backed by Qdrant collections
// ---------------------------------------------------------------------------

export const search_laws: Tool = {
    name: "search_laws",
    description: "Searches the laws_collection vector database for statutes and articles.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query) return { error: "query is required" };
        try {
            const results = await searchKnowledgeBase("laws_collection", query, 3);
            return { results };
        } catch (e: any) {
            return { error: e.message };
        }
    },
};

export const search_cases: Tool = {
    name: "search_cases",
    description: "Searches the cases_collection vector database for judicial precedents.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query) return { error: "query is required" };
        try {
            const results = await searchKnowledgeBase("cases_collection", query, 3);
            return { results };
        } catch (e: any) {
            return { error: e.message };
        }
    },
};

export const search_patents: Tool = {
    name: "search_patents",
    description: "Searches the patents_collection vector database for prior arts.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query) return { error: "query is required" };
        try {
            const results = await searchKnowledgeBase("patents_collection", query, 3);
            return { results };
        } catch (e: any) {
            return { error: e.message };
        }
    },
};
export { fetch_prior_art } from './fetch_prior_art';
