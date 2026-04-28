#!/usr/bin/env -S npx tsx
import fs from "node:fs";
import path from "node:path";

interface Args {
  query: string;
  output?: string;
  num: number;
  page: number;
  apiKey?: string;
}

function parseArgs(argv: string[]): Args {
  let query = "";
  let output: string | undefined;
  let num = 10;
  let page = 1;
  let apiKey: string | undefined;

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--query" && argv[i + 1]) query = argv[++i];
    else if (arg === "--output" && argv[i + 1]) output = argv[++i];
    else if (arg === "--num" && argv[i + 1]) num = Number(argv[++i]);
    else if (arg === "--page" && argv[i + 1]) page = Number(argv[++i]);
    else if (arg === "--api-key" && argv[i + 1]) apiKey = argv[++i];
  }

  if (!query.trim()) {
    throw new Error("--query is required");
  }
  if (!Number.isFinite(num) || num <= 0 || num > 100) {
    throw new Error("--num must be within 1..100");
  }
  if (!Number.isFinite(page) || page < 1) {
    throw new Error("--page must be >= 1");
  }

  return { query: query.trim(), output, num, page, apiKey };
}

function defaultOutputPath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.resolve(process.cwd(), "rag_qa", "output", "demo", `google_patents_raw_${stamp}.json`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const apiKey = args.apiKey || process.env.SERPAPI_API_KEY;
  if (!apiKey) {
    throw new Error("SERPAPI_API_KEY is required (or pass --api-key)");
  }

  const params = new URLSearchParams({
    engine: "google_patents",
    q: args.query,
    num: String(args.num),
    page: String(args.page),
    api_key: apiKey,
  });

  const url = `https://serpapi.com/search.json?${params.toString()}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`SerpAPI request failed: ${response.status} ${await response.text()}`);
  }

  const payload = await response.json();
  const outPath = path.resolve(process.cwd(), args.output || defaultOutputPath());
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const wrapped = {
    source: "serpapi_google_patents",
    query: args.query,
    fetched_at: new Date().toISOString(),
    request: {
      engine: "google_patents",
      num: args.num,
      page: args.page,
    },
    payload,
  };

  fs.writeFileSync(outPath, JSON.stringify(wrapped, null, 2), "utf-8");

  const organicCount = Array.isArray(payload?.organic_results) ? payload.organic_results.length : 0;
  console.log(`[fetch_google_patents_demo] query=\"${args.query}\"`);
  console.log(`[fetch_google_patents_demo] organic_results=${organicCount}`);
  console.log(`[fetch_google_patents_demo] output=${outPath}`);
}

main().catch((err) => {
  console.error("[fetch_google_patents_demo] ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
