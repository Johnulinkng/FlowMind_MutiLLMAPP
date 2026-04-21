/**
 * RAG retrieval collector — uses the same business functions as the legal agent.
 * Lives under agent-orchestrator so TS/CJS resolution matches the service package.
 *
 * Run:
 *   cd backend/services/agent-orchestrator
 *   npx tsx scripts/rag-qa/collect-retrieval.ts
 *
 * Options:
 *   --golden <path>   JSONL cases (default: repo rag_qa/prompts/golden.jsonl)
 *   --with-direct       Also emit mode "direct" (searchKnowledgeBase, limit 5)
 */

import fs from "node:fs";
import path from "node:path";

import { search_laws, search_cases, search_patents } from "../../src/legal/tools/index";
import { searchKnowledgeBase } from "../../src/legal/rag/qdrant.service";

const ORCHESTRATOR_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(ORCHESTRATOR_ROOT, "../../..");
const DEFAULT_GOLDEN = path.join(REPO_ROOT, "rag_qa", "prompts", "golden.jsonl");

const EMBEDDING_MODEL = "dashscope/text-embedding-v3";

type CollectionKey = "laws" | "cases" | "patents";

interface GoldenRow {
    id: string;
    prompt: string;
    collections?: CollectionKey[];
    notes?: string;
}

interface ToolLike {
    execute: (args: Record<string, unknown>) => Promise<unknown>;
}

function loadOrchestratorEnv(): void {
    const envPath = path.join(ORCHESTRATOR_ROOT, ".env");
    if (!fs.existsSync(envPath)) {
        console.warn("[rag_qa] Missing .env at", envPath, "— using process.env only");
        return;
    }
    const content = fs.readFileSync(envPath, "utf-8");
    for (const line of content.split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq === -1) continue;
        const key = t.slice(0, eq).trim();
        if (process.env[key] !== undefined) continue;
        let val = t.slice(eq + 1).trim();
        if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
        ) {
            val = val.slice(1, -1);
        }
        process.env[key] = val;
    }
}

function parseArgs(argv: string[]): { goldenPath: string; withDirect: boolean } {
    let goldenPath = DEFAULT_GOLDEN;
    let withDirect = false;
    for (let i = 2; i < argv.length; i++) {
        if (argv[i] === "--with-direct") withDirect = true;
        else if (argv[i] === "--golden" && argv[i + 1]) {
            goldenPath = path.resolve(process.cwd(), argv[++i]);
        }
    }
    return { goldenPath, withDirect };
}

function metaBase(limit: number, text: string) {
    return {
        timestamp: new Date().toISOString(),
        limit,
        embedding_model: EMBEDDING_MODEL,
        retrieval_char_count: text.length,
        empty: !text || text.trim().length === 0,
        qdrant_url: process.env.QDRANT_URL || "http://127.0.0.1:6333",
        litellm_proxy_base_url:
            process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000",
    };
}

async function main(): Promise<void> {
    loadOrchestratorEnv();
    const { goldenPath, withDirect } = parseArgs(process.argv);

    if (!fs.existsSync(goldenPath)) {
        console.error("[rag_qa] Golden file not found:", goldenPath);
        process.exit(1);
    }

    const toolByCollection: Record<CollectionKey, ToolLike> = {
        laws: search_laws as ToolLike,
        cases: search_cases as ToolLike,
        patents: search_patents as ToolLike,
    };

    const qdrantCollection: Record<CollectionKey, string> = {
        laws: "laws_collection",
        cases: "cases_collection",
        patents: "patents_collection",
    };

    const lines = fs
        .readFileSync(goldenPath, "utf-8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);

    const outDir = path.join(REPO_ROOT, "rag_qa", "output");
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outFile = path.join(outDir, `run-${stamp}.jsonl`);
    const out = fs.createWriteStream(outFile, { encoding: "utf-8" });

    let ok = 0;
    let errs = 0;
    let emptyHits = 0;

    const defaultCollections: CollectionKey[] = ["laws", "cases", "patents"];

    for (const line of lines) {
        let row: GoldenRow;
        try {
            row = JSON.parse(line) as GoldenRow;
        } catch {
            console.warn("[rag_qa] Skip invalid JSON line");
            errs++;
            continue;
        }
        if (!row.id || !row.prompt) {
            console.warn("[rag_qa] Skip row missing id or prompt");
            errs++;
            continue;
        }

        const collections = row.collections?.length
            ? row.collections
            : defaultCollections;

        for (const col of collections) {
            if (!toolByCollection[col]) {
                console.warn("[rag_qa] Unknown collection", col, "for id", row.id);
                errs++;
                continue;
            }

            let retrievalText = "";
            let error: string | null = null;
            try {
                const res = (await toolByCollection[col].execute({
                    query: row.prompt,
                })) as { results?: string; error?: string };
                if (res?.error) {
                    error = res.error;
                    errs++;
                } else {
                    retrievalText = (res?.results as string) ?? "";
                    ok++;
                    if (!retrievalText.trim()) emptyHits++;
                }
            } catch (e: unknown) {
                error = e instanceof Error ? e.message : String(e);
                errs++;
            }

            const rec = {
                id: row.id,
                prompt: row.prompt,
                collection: col,
                mode: "tool" as const,
                retrieval_text: retrievalText,
                error,
                notes: row.notes ?? null,
                meta: metaBase(3, retrievalText),
            };
            out.write(JSON.stringify(rec) + "\n");

            if (withDirect) {
                let dText = "";
                let dErr: string | null = null;
                try {
                    dText = await searchKnowledgeBase(
                        qdrantCollection[col],
                        row.prompt,
                        5
                    );
                    if (!dText.trim()) emptyHits++;
                } catch (e: unknown) {
                    dErr = e instanceof Error ? e.message : String(e);
                    errs++;
                }
                const recD = {
                    id: row.id,
                    prompt: row.prompt,
                    collection: col,
                    mode: "direct" as const,
                    retrieval_text: dText,
                    error: dErr,
                    notes: row.notes ?? null,
                    meta: metaBase(5, dText),
                };
                out.write(JSON.stringify(recD) + "\n");
            }
        }
    }

    await new Promise<void>((resolve, reject) => {
        out.end((e: Error | null | undefined) => (e ? reject(e) : resolve()));
    });

    console.log("[rag_qa] Wrote", outFile);
    console.log(
        "[rag_qa] Summary: successful tool calls",
        ok,
        "errors",
        errs,
        "empty tool hits",
        emptyHits
    );
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
