"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetch_prior_art = exports.search_patents = exports.search_cases = exports.search_laws = exports.task_subagent = exports.execute_sandbox = exports.list_files = exports.write_canvas_artifacts = exports.write_file = exports.read_file = exports.write_todos = exports.draft_oa_reply = exports.translate_document = void 0;
const filesystem_1 = require("../middleware/filesystem");
const qdrant_service_1 = require("../rag/qdrant.service");
const oa_artifacts_1 = require("../oa-artifacts");
var translate_document_1 = require("./translate_document");
Object.defineProperty(exports, "translate_document", { enumerable: true, get: function () { return translate_document_1.translate_document; } });
var draft_oa_reply_1 = require("./draft_oa_reply");
Object.defineProperty(exports, "draft_oa_reply", { enumerable: true, get: function () { return draft_oa_reply_1.draft_oa_reply; } });
// ---------------------------------------------------------------------------
// VFS Tools - backed by the in-memory VirtualFileSystem singleton
// ---------------------------------------------------------------------------
exports.write_todos = {
    name: "write_todos",
    description: "Writes the current task TODO list to the VFS at todos.txt.",
    execute: async (args) => {
        const todos = args.todos ?? [];
        const content = todos.map((t, i) => `${i + 1}. ${t}`).join("\n");
        filesystem_1.globalVFS.write("todos.txt", content);
        return { status: "updated", count: todos.length };
    },
};
exports.read_file = {
    name: "read_file",
    description: "Reads a virtual workspace file such as facts.txt, draft.txt, opinion_response.txt, or claims_amendment.txt. Uploaded case documents are already available in the model context.",
    execute: async (args) => {
        const path = args.path ?? "";
        if (!path)
            return { error: "path is required" };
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
            }
            catch (err) {
                return { error: `Failed to read remote document: ${err.message}` };
            }
        }
        const content = filesystem_1.globalVFS.read(path);
        if (content === null)
            return { error: `File not found in Virtual FS: ${path}` };
        return { path, content };
    },
};
exports.write_file = {
    name: "write_file",
    description: "Writes content to a file in the virtual filesystem.",
    execute: async (args) => {
        const path = args.path ?? "";
        const content = args.content ?? "";
        if (!path)
            return { error: "path is required" };
        filesystem_1.globalVFS.write(path, content);
        return { status: "written", path, bytes: content.length };
    },
};
exports.write_canvas_artifacts = {
    name: "write_canvas_artifacts",
    description: "Writes one or more non-OA structured canvas artifacts chosen by the model, such as legal drafts, legal opinions, memos, or strategy notes. For formal patent OA reply drafting, use draft_oa_reply instead.",
    execute: async (args) => {
        const rawArtifacts = Array.isArray(args.artifacts) ? args.artifacts : [];
        const artifacts = (0, oa_artifacts_1.normalizeCanvasArtifacts)(rawArtifacts);
        const intent = String(args.intent || "document_drafting").trim() || "document_drafting";
        if ((0, oa_artifacts_1.isOaIntent)(intent)) {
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
        filesystem_1.globalVFS.write("canvas_artifacts.json", JSON.stringify(payload, null, 2));
        const oaIntent = (0, oa_artifacts_1.isOaIntent)(intent);
        const mapped = oaIntent ? (0, oa_artifacts_1.mapOaArtifactsToDualDocs)(artifacts) : { opinionResponse: "", claimsAmendment: "" };
        if (oaIntent) {
            // OA snapshot semantics: always overwrite both slots, including empty strings,
            // so missing docs in later writes clear stale content from earlier writes.
            filesystem_1.globalVFS.write("opinion_response.txt", mapped.opinionResponse);
            filesystem_1.globalVFS.write("claims_amendment.txt", mapped.claimsAmendment);
        }
        return {
            status: "written",
            artifactCount: artifacts.length,
            titles: artifacts.map((artifact) => artifact.title),
            mappedOaDocs: {
                opinion: Boolean(mapped.opinionResponse),
                claims: Boolean(mapped.claimsAmendment),
            },
        };
    },
};
exports.list_files = {
    name: "ls",
    description: "Lists all files currently in the virtual filesystem.",
    execute: async (_args) => {
        return { files: filesystem_1.globalVFS.list() };
    },
};
// Sandbox and sub-agent spawning remain Phase 5 infrastructure items
exports.execute_sandbox = {
    name: "execute",
    description: "Executes code in a sandbox. Requires Phase 5 QuickJS deployment.",
    execute: async (_args) => {
        return { error: "Sandbox infrastructure requires Phase 5 deployment." };
    },
};
exports.task_subagent = {
    name: "task",
    description: "Spawns a sub-agent. Requires Phase 5 queue system.",
    execute: async (_args) => {
        return { error: "Subagent spawning requires Phase 5 queue system." };
    },
};
// ---------------------------------------------------------------------------
// RAG Search Tools - backed by Qdrant collections
// ---------------------------------------------------------------------------
exports.search_laws = {
    name: "search_laws",
    description: "Searches the laws_collection vector database for statutes and articles.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query)
            return { error: "query is required" };
        try {
            const results = await (0, qdrant_service_1.searchKnowledgeBase)("laws_collection", query, 3);
            return { results };
        }
        catch (e) {
            return { error: e.message };
        }
    },
};
exports.search_cases = {
    name: "search_cases",
    description: "Searches the cases_collection vector database for judicial precedents.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query)
            return { error: "query is required" };
        try {
            const results = await (0, qdrant_service_1.searchKnowledgeBase)("cases_collection", query, 3);
            return { results };
        }
        catch (e) {
            return { error: e.message };
        }
    },
};
exports.search_patents = {
    name: "search_patents",
    description: "Searches the patents_collection vector database for prior arts.",
    execute: async (args) => {
        const query = args.query ?? args.q ?? "";
        if (!query)
            return { error: "query is required" };
        try {
            const results = await (0, qdrant_service_1.searchKnowledgeBase)("patents_collection", query, 3);
            return { results };
        }
        catch (e) {
            return { error: e.message };
        }
    },
};
var fetch_prior_art_1 = require("./fetch_prior_art");
Object.defineProperty(exports, "fetch_prior_art", { enumerable: true, get: function () { return fetch_prior_art_1.fetch_prior_art; } });
