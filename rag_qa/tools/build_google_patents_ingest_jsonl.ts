#!/usr/bin/env -S npx tsx
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

type AnyObj = Record<string, any>;

interface Args {
  input: string;
  output?: string;
  query?: string;
}

function parseArgs(argv: string[]): Args {
  let input = "";
  let output: string | undefined;
  let query: string | undefined;

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && argv[i + 1]) input = argv[++i];
    else if (arg === "--output" && argv[i + 1]) output = argv[++i];
    else if (arg === "--query" && argv[i + 1]) query = argv[++i];
  }

  if (!input) {
    throw new Error("--input is required");
  }

  return { input, output, query };
}

function defaultOutputPath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.resolve(process.cwd(), "rag_qa", "output", "demo", `google_patents_ingest_${stamp}.jsonl`);
}

function clean(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function pickFirst(...values: unknown[]): string {
  for (const v of values) {
    const c = clean(v);
    if (c) return c;
  }
  return "";
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return `${text.slice(0, limit - 3)}...`;
}

function asStringArray(values: unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const c = clean(v);
    if (c) out.push(c);
  }
  return out;
}

function stableId(seed: string): string {
  return createHash("sha1").update(seed).digest("hex").slice(0, 16);
}

function extractIpcCpcFromLens(record: AnyObj): string {
  const ipcr = record?.biblio?.classifications_ipcr?.classifications;
  const cpc = record?.biblio?.classifications_cpc?.classifications;

  const symbols = new Set<string>();
  const collect = (arr: any) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const sym = clean(item?.symbol);
      if (sym) symbols.add(sym);
    }
  };

  collect(ipcr);
  collect(cpc);
  return Array.from(symbols).slice(0, 12).join(", ");
}

function extractAssigneeFromLens(record: AnyObj): string {
  const applicants = record?.biblio?.parties?.applicants;
  if (!Array.isArray(applicants)) return "";
  const names: string[] = [];
  for (const a of applicants) {
    const name = pickFirst(a?.extracted_name?.value, a?.name, a?.value);
    if (name) names.push(name);
  }
  return names.slice(0, 5).join("; ");
}

function extractTitleFromLens(record: AnyObj): string {
  const titles = record?.biblio?.invention_title;
  if (!Array.isArray(titles) || titles.length === 0) return "";

  const en = titles.find((t: any) => clean(t?.lang).toLowerCase() === "en");
  if (en?.text) return clean(en.text);
  return clean(titles[0]?.text);
}

function extractAbstractFromLens(record: AnyObj): string {
  const abs = record?.abstract;
  if (!Array.isArray(abs) || abs.length === 0) return "";
  const en = abs.find((t: any) => clean(t?.lang).toLowerCase() === "en");
  if (en?.text) return clean(en.text);
  return clean(abs[0]?.text);
}

function normalizeLensRecord(record: AnyObj, index: number, sourcePath: string, query: string) {
  const publicationNumber = pickFirst(
    record?.doc_key,
    `${clean(record?.jurisdiction)}${clean(record?.doc_number)}${clean(record?.kind)}`
  );
  const title = pickFirst(extractTitleFromLens(record), record?.title);
  const abstract = pickFirst(extractAbstractFromLens(record), record?.summary);
  const claimsSnippet = pickFirst(record?.claims_snippet, record?.claims, record?.snippet);
  const ipcCpc = extractIpcCpcFromLens(record);
  const assignee = extractAssigneeFromLens(record);
  const publishedDate = pickFirst(record?.date_published, record?.biblio?.publication_reference?.date);

  const text = truncate(
    [
      `Title: ${title || "Unknown"}`,
      `Abstract: ${abstract || "Unknown"}`,
      `Claims_snippet: ${claimsSnippet || "Unknown"}`,
      `IPC/CPC: ${ipcCpc || "Unknown"}`,
      `Publication number: ${publicationNumber || "Unknown"}`,
      `Assignee: ${assignee || "Unknown"}`,
      `Published date: ${publishedDate || "Unknown"}`,
    ].join("\n"),
    2200
  );

  const seed = `${publicationNumber}|${title}|${index}`;
  const id = `google-patent-${stableId(seed)}`;

  return {
    id,
    text,
    source: "google_patents_demo",
    metadata: {
      provider: "lens_fallback",
      query,
      rank: index + 1,
      publication_number: publicationNumber,
      title,
      abstract,
      claims_snippet: claimsSnippet,
      ipc_cpc: ipcCpc,
      assignee,
      published_date: publishedDate,
      source_path: sourcePath,
    },
  };
}

function extractIpcCpcFromSerp(item: AnyObj): string {
  const classes = asStringArray([
    ...(Array.isArray(item?.ipc) ? item.ipc : []),
    ...(Array.isArray(item?.cpc) ? item.cpc : []),
    item?.classification,
    item?.ipc_classification,
    item?.cpc_classification,
  ]);
  return classes.slice(0, 12).join(", ");
}

function normalizeSerpRecord(item: AnyObj, index: number, sourcePath: string, query: string) {
  const publicationNumber = pickFirst(
    item?.publication_number,
    item?.patent_number,
    item?.patent_id,
    item?.result_id,
    item?.position
  );
  const title = pickFirst(item?.title, item?.name);
  const abstract = pickFirst(item?.snippet, item?.abstract, item?.summary);
  const claimsSnippet = pickFirst(item?.claims_snippet, item?.claims, item?.claim);
  const ipcCpc = extractIpcCpcFromSerp(item);
  const assignee = pickFirst(item?.assignee, item?.assignee_name, item?.applicant, item?.inventor);
  const publishedDate = pickFirst(item?.publication_date, item?.filing_date, item?.priority_date, item?.date);

  const text = truncate(
    [
      `Title: ${title || "Unknown"}`,
      `Abstract: ${abstract || "Unknown"}`,
      `Claims_snippet: ${claimsSnippet || "Unknown"}`,
      `IPC/CPC: ${ipcCpc || "Unknown"}`,
      `Publication number: ${publicationNumber || "Unknown"}`,
      `Assignee: ${assignee || "Unknown"}`,
      `Published date: ${publishedDate || "Unknown"}`,
    ].join("\n"),
    2200
  );

  const seed = `${publicationNumber}|${title}|${index}`;
  const id = `google-patent-${stableId(seed)}`;

  return {
    id,
    text,
    source: "google_patents_demo",
    metadata: {
      provider: "serpapi_google_patents",
      query,
      rank: index + 1,
      publication_number: publicationNumber,
      title,
      abstract,
      claims_snippet: claimsSnippet,
      ipc_cpc: ipcCpc,
      assignee,
      published_date: publishedDate,
      source_path: sourcePath,
      raw: {
        link: pickFirst(item?.link),
      },
    },
  };
}

function parseJsonl(filePath: string): AnyObj[] {
  return fs
    .readFileSync(filePath, "utf-8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, idx) => {
      try {
        return JSON.parse(line) as AnyObj;
      } catch {
        throw new Error(`Invalid JSONL at line ${idx + 1}`);
      }
    });
}

function loadRecords(inputPath: string): { records: AnyObj[]; sourceType: "serpapi" | "lens_jsonl"; query: string } {
  if (inputPath.toLowerCase().endsWith(".jsonl")) {
    return { records: parseJsonl(inputPath), sourceType: "lens_jsonl", query: "" };
  }

  const data = JSON.parse(fs.readFileSync(inputPath, "utf-8"));
  const payload = data?.payload ?? data;

  if (Array.isArray(payload?.organic_results)) {
    return {
      records: payload.organic_results,
      sourceType: "serpapi",
      query: clean(data?.query || payload?.search_parameters?.q || payload?.search_metadata?.query || ""),
    };
  }

  if (Array.isArray(data)) {
    return { records: data, sourceType: "lens_jsonl", query: "" };
  }

  throw new Error("Unsupported input format: expected SerpAPI JSON (with organic_results) or JSONL fallback");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const inputPath = path.resolve(process.cwd(), args.input);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const outPath = path.resolve(process.cwd(), args.output || defaultOutputPath());
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const loaded = loadRecords(inputPath);
  const effectiveQuery = clean(args.query || loaded.query || "fallback-query");

  const normalized = loaded.records
    .map((item, idx) => {
      if (loaded.sourceType === "serpapi") {
        return normalizeSerpRecord(item, idx, inputPath, effectiveQuery);
      }
      return normalizeLensRecord(item, idx, inputPath, effectiveQuery);
    })
    .filter((row) => clean(row.text).length > 0);

  if (normalized.length === 0) {
    throw new Error("No records normalized for ingest");
  }

  fs.writeFileSync(outPath, normalized.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");

  console.log(`[build_google_patents_ingest_jsonl] source=${loaded.sourceType}`);
  console.log(`[build_google_patents_ingest_jsonl] records=${normalized.length}`);
  console.log(`[build_google_patents_ingest_jsonl] output=${outPath}`);
}

main().catch((err) => {
  console.error("[build_google_patents_ingest_jsonl] ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
