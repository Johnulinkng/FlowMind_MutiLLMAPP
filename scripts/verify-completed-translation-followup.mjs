import fs from "node:fs/promises";
import path from "node:path";

const DRAFT_READY_MARKER = "__DRAFT_READY__";

function parseArgs(values) {
  const args = {};
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    if (!item?.startsWith("--")) continue;
    const key = item.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) args[key] = "true";
    else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function countDraftReadyMessages(messages) {
  return Array.isArray(messages)
    ? messages.filter(message => (
      message?.role === "assistant"
      && String(message?.content || "").includes(DRAFT_READY_MARKER)
    )).length
    : 0;
}

function getLastAssistantMessage(messages) {
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") return messages[index];
  }
  return null;
}

class FollowupSmokeClient {
  constructor({ apiBaseUrl, identifier, password }) {
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, "");
    this.identifier = identifier;
    this.password = password;
    this.cookies = new Map();
  }

  captureCookies(headers) {
    const setCookies = typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie")].filter(Boolean);
    for (const setCookie of setCookies) {
      const pair = String(setCookie || "").split(";", 1)[0] || "";
      const separator = pair.indexOf("=");
      if (separator > 0) {
        this.cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
      }
    }
  }

  buildHeaders(json = false) {
    const headers = new Headers();
    if (json) headers.set("Content-Type", "application/json");
    if (this.cookies.size > 0) {
      headers.set("Cookie", [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    return headers;
  }

  async login() {
    await this.requestJson("/api/auth/login", {
      method: "POST",
      body: { identifier: this.identifier, password: this.password },
    });
  }

  async requestJson(pathname, options = {}) {
    const hasBody = options.body !== undefined;
    const response = await fetch(`${this.apiBaseUrl}${pathname}`, {
      method: options.method || "GET",
      headers: this.buildHeaders(hasBody),
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
    this.captureCookies(response.headers);
    const raw = await response.text();
    const payload = raw ? JSON.parse(raw) : null;
    if (!response.ok) {
      throw new Error(String(payload?.error || payload?.message || `${response.status} ${response.statusText}`));
    }
    return payload;
  }

  async fetchMessages(sessionId) {
    return this.requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`);
  }

  async runLegalStream({ query, caseId, sessionId, timeoutMs }) {
    const search = new URLSearchParams({ q: query, caseId, sessionId });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = this.buildHeaders();
    headers.set("Accept", "text/event-stream");
    const response = await fetch(`${this.apiBaseUrl}/api/v1/legal/stream?${search.toString()}`, {
      headers,
      signal: controller.signal,
    });
    this.captureCookies(response.headers);
    if (!response.ok || !response.body) {
      clearTimeout(timer);
      throw new Error(`SSE request failed: ${response.status} ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events = [];
    const eventTypeCount = {};
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const chunk of chunks) {
          const dataLine = chunk.split("\n").map(line => line.trim()).find(line => line.startsWith("data:"));
          if (!dataLine) continue;
          const raw = dataLine.slice("data:".length).trim();
          if (!raw) continue;
          let event;
          try {
            event = JSON.parse(raw);
          } catch {
            continue;
          }
          events.push(event);
          const type = String(event?.type || "unknown");
          eventTypeCount[type] = (eventTypeCount[type] || 0) + 1;
        }
      }
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
    return {
      ok: events.some(event => event?.type === "done"),
      events,
      eventTypeCount,
    };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiBaseUrl = args["api-base-url"] || "https://test.flowmind.love";
  const identifier = args.identifier || process.env.FLOWMIND_BENCH_IDENTIFIER || "";
  const password = args.password || process.env.FLOWMIND_BENCH_PASSWORD || "";
  const reportPath = path.resolve(args.report || "");
  const outputPath = path.resolve(args.output || "benchmarks/results/completed-translation-followup-smoke.json");
  const timeoutMs = Number(args["stream-timeout-ms"] || 300000);
  if (!identifier || !password) throw new Error("Missing test login credentials.");
  if (!args.report) throw new Error("Pass --report with the completed translation benchmark report.");

  const translationReport = JSON.parse(await fs.readFile(reportPath, "utf8"));
  const translation = translationReport.scenarios?.find(scenario => scenario?.id === "translation");
  if (!translation?.ok || !translation?.data?.sessionId || !translation?.data?.caseId) {
    throw new Error("The initial translation did not complete with a reusable case and session.");
  }

  const client = new FollowupSmokeClient({ apiBaseUrl, identifier, password });
  await client.login();
  const messagesBefore = await client.fetchMessages(translation.data.sessionId);
  const draftReadyBefore = countDraftReadyMessages(messagesBefore);
  const stream = await client.runLegalStream({
    query: "可以",
    caseId: translation.data.caseId,
    sessionId: translation.data.sessionId,
    timeoutMs,
  });
  const messagesAfter = await client.fetchMessages(translation.data.sessionId);
  const latestAssistant = getLastAssistantMessage(messagesAfter);
  const draftReadyAfter = countDraftReadyMessages(messagesAfter);
  const documentParseModes = stream.events
    .filter(event => event?.type === "document_parse_mode")
    .map(event => event?.data)
    .filter(Boolean);
  const toolExecutions = stream.events
    .filter(event => event?.type === "tool_execution")
    .map(event => event?.data)
    .filter(Boolean);
  const hasFileReadingStage = stream.events.some(event => (
    event?.type === "processing_stage" && event?.data?.stage === "file_reading"
  ));
  const checks = {
    initialCanvasProduced: draftReadyBefore > 0,
    followupCompleted: stream.ok === true,
    followupClassifiedAsOther: documentParseModes.at(-1)?.intent === "other",
    noFollowupFileReadingStage: !hasFileReadingStage,
    noFollowupCanvasIntent: (stream.eventTypeCount.canvas_intent || 0) === 0,
    noFollowupVfsUpdate: (stream.eventTypeCount.vfs_update || 0) === 0,
    noFollowupDraftSnapshot: (stream.eventTypeCount.draft_snapshot || 0) === 0,
    noFollowupToolExecution: toolExecutions.length === 0,
    noDuplicateCanvasArtifact: draftReadyAfter === draftReadyBefore,
    followupReplyHasNoCanvasMarker: !String(latestAssistant?.content || "").includes(DRAFT_READY_MARKER),
  };
  const result = {
    generatedAt: new Date().toISOString(),
    initialTranslation: {
      caseId: translation.data.caseId,
      sessionId: translation.data.sessionId,
      durationMs: translation.durationMs,
    },
    followup: {
      query: "可以",
      eventTypeCount: stream.eventTypeCount,
      eventCount: stream.events.length,
      documentParseModes,
      toolExecutions,
      latestAssistantContent: String(latestAssistant?.content || ""),
      draftReadyBefore,
      draftReadyAfter,
    },
    checks,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify(result, null, 2));
  if (Object.values(checks).some(value => value !== true)) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
