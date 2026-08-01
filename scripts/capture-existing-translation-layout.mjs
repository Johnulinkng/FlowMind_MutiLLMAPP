import fs from "node:fs/promises";
import path from "node:path";

const args = parseArgs(process.argv.slice(2));
const apiBaseUrl = String(args["api-base-url"] || "https://test.flowmind.love").replace(/\/+$/, "");
const sessionId = String(args["session-id"] || "").trim();
const caseId = String(args["case-id"] || "").trim();
const identifier = String(process.env.FLOWMIND_BENCH_IDENTIFIER || "").trim();
const password = String(process.env.FLOWMIND_BENCH_PASSWORD || "").trim();
const outputDir = path.resolve(String(args["output-dir"] || "benchmarks/results/existing-translation-layout"));
const requestedPages = String(args.pages || "2,14,19")
  .split(",")
  .map(value => Number(value.trim()))
  .filter(value => Number.isInteger(value) && value > 0);

if (!sessionId || !caseId) throw new Error("--session-id and --case-id are required");
if (!identifier || !password) throw new Error("FLOWMIND_BENCH_IDENTIFIER and FLOWMIND_BENCH_PASSWORD are required");

let cookie = "";

await fs.mkdir(outputDir, { recursive: true });
await requestJson("/api/auth/login", {
  method: "POST",
  body: { identifier, password },
  captureCookie: true,
});

const messages = await requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`);
let canvas = null;
let assistantMessageId = "";
for (const message of [...messages].reverse()) {
  if (message?.role !== "assistant" || !message?.id) continue;
  try {
    const candidate = await requestJson(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/canvas/${encodeURIComponent(message.id)}`,
    );
    if (candidate?.files?.["translation_layout.json"]) {
      canvas = candidate;
      assistantMessageId = message.id;
      break;
    }
  } catch {
    // Older assistant messages may not own a Canvas snapshot.
  }
}
if (!canvas) throw new Error(`No translation Canvas found for session ${sessionId}`);

const files = canvas.files || {};
const layout = parseJsonFile(files, "translation_layout.json", null);
const segments = parseJsonFile(files, "segments.json", []);
const drafts = parseJsonFile(files, "draft_segments.json", {});
if (!layout?.docId || !Array.isArray(layout.pages)) throw new Error("Translation layout is incomplete");

const translationTargets = Object.fromEntries(
  Object.entries(drafts)
    .filter(([segmentId, value]) => segmentId && typeof value?.target === "string")
    .map(([segmentId, value]) => [segmentId, value.target]),
);
const translationBlockTargets = Object.fromEntries(
  layout.pages.flatMap(page =>
    (page.blocks || [])
      .filter(block => block?.id && block?.segmentId && typeof translationTargets[block.segmentId] === "string")
      .map(block => [block.id, translationTargets[block.segmentId]]),
  ),
);
const exportBody = {
  draftContent: Object.values(translationTargets).join("\n\n"),
  translationLayoutDocId: layout.docId,
  translationTargets,
  translationBlockTargets,
};

await Promise.all([
  fs.writeFile(path.join(outputDir, "translation_layout.json"), JSON.stringify(layout, null, 2)),
  fs.writeFile(path.join(outputDir, "segments.json"), JSON.stringify(segments, null, 2)),
  fs.writeFile(path.join(outputDir, "draft_segments.json"), JSON.stringify(drafts, null, 2)),
  fs.writeFile(
    path.join(outputDir, "metadata.json"),
    JSON.stringify({ sessionId, caseId, assistantMessageId, canvasId: canvas.id, docId: layout.docId }, null, 2),
  ),
  requestBuffer(`/api/v1/cases/${encodeURIComponent(caseId)}/export/docx`, { method: "POST", body: exportBody })
    .then(buffer => fs.writeFile(path.join(outputDir, "translation.docx"), buffer)),
  requestBuffer(`/api/v1/cases/${encodeURIComponent(caseId)}/export/pdf`, { method: "POST", body: exportBody })
    .then(buffer => fs.writeFile(path.join(outputDir, "translation.pdf"), buffer)),
  requestBuffer(`/api/v1/documents/${encodeURIComponent(layout.docId)}/raw`)
    .then(buffer => fs.writeFile(path.join(outputDir, "source.pdf"), buffer)),
]);

for (const pageNumber of requestedPages) {
  const page = layout.pages.find(candidate => candidate.pageNumber === pageNumber);
  if (!page) continue;
  await requestBuffer(`/api/v1/documents/${encodeURIComponent(layout.docId)}/pages/${pageNumber}/image`)
    .then(buffer => fs.writeFile(path.join(outputDir, `page-${pageNumber}-source.png`), buffer));

  const figures = (page.blocks || [])
    .filter(block => ["figure", "formula", "barcode"].includes(block.kind))
    .sort((left, right) => boxArea(right.box2d) - boxArea(left.box2d));
  const figure = figures[0];
  if (!figure) continue;
  const payload = { translationTargets, translationBlockTargets };
  try {
    await Promise.all([
      requestBuffer(
        `/api/v1/documents/${encodeURIComponent(layout.docId)}/pages/${pageNumber}/blocks/${encodeURIComponent(figure.id)}/image`,
      ).then(buffer => fs.writeFile(path.join(outputDir, `page-${pageNumber}-figure-source.png`), buffer)),
      requestBuffer(
        `/api/v1/documents/${encodeURIComponent(layout.docId)}/pages/${pageNumber}/blocks/${encodeURIComponent(figure.id)}/translated-image`,
        { method: "POST", body: payload },
      ).then(buffer => fs.writeFile(path.join(outputDir, `page-${pageNumber}-figure-translated.png`), buffer)),
    ]);
  } catch (error) {
    console.warn(
      `[capture-layout] skipped stale figure block page=${pageNumber} block=${figure.id}: ${error?.message || error}`,
    );
  }
}

console.log(JSON.stringify({
  sessionId,
  caseId,
  assistantMessageId,
  canvasId: canvas.id,
  docId: layout.docId,
  pageCount: layout.pages.length,
  requestedPages,
  outputDir,
}, null, 2));

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value?.startsWith("--")) continue;
    const key = value.slice(2);
    const next = values[index + 1];
    parsed[key] = next && !next.startsWith("--") ? values[++index] : true;
  }
  return parsed;
}

function parseJsonFile(files, name, fallback) {
  try {
    return JSON.parse(files?.[name] || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

function boxArea(box) {
  if (!Array.isArray(box) || box.length !== 4) return 0;
  return Math.max(0, Number(box[2]) - Number(box[0])) * Math.max(0, Number(box[3]) - Number(box[1]));
}

async function requestJson(pathname, options = {}) {
  const response = await request(pathname, options);
  return response.json();
}

async function requestBuffer(pathname, options = {}) {
  const response = await request(pathname, options);
  return Buffer.from(await response.arrayBuffer());
}

async function request(pathname, options = {}) {
  const headers = new Headers({ Accept: "application/json" });
  if (cookie) headers.set("Cookie", cookie);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${apiBaseUrl}${pathname}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (options.captureCookie) {
    const values = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    cookie = values.map(value => value.split(";", 1)[0]).join("; ");
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`${options.method || "GET"} ${pathname} failed (${response.status}): ${detail.slice(0, 500)}`);
  }
  return response;
}
