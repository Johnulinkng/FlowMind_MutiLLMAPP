import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");
const DEPLOY_DIR = path.join(ROOT_DIR, "deploy");
const COMPOSE_FILE = path.join(DEPLOY_DIR, "docker-compose.yml");
const COMPOSE_ENV = path.join(DEPLOY_DIR, ".env");
const DEFAULT_RESULTS_DIR = path.join(ROOT_DIR, "benchmarks", "results");
const DEFAULT_HEALTH_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_STREAM_TIMEOUT_MS = 12 * 60 * 1000;

const SCENARIO_LOADERS = {
  translation: () => import("../benchmarks/scenarios/translation.mjs"),
  oa: () => import("../benchmarks/scenarios/oa.mjs"),
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (isTrueFlag(args.help) || isTrueFlag(args.h)) {
    printUsage();
    return;
  }
  const deployEnv = await loadDotEnvSafe(COMPOSE_ENV);
  const shouldStartDocker = !isTrueFlag(args["no-docker-up"]);
  const shouldBuildImages = !isTrueFlag(args["no-build"]);
  const shouldDockerDown = isTrueFlag(args["docker-down"]);
  const apiBaseUrl = trimTrailingSlash(
    args["api-base-url"] || process.env.FLOWMIND_BENCH_API_BASE_URL || "http://127.0.0.1:4300"
  );
  const identifier =
    args.identifier ||
    process.env.FLOWMIND_BENCH_IDENTIFIER ||
    process.env.FLOWMIND_TEST_IDENTIFIER ||
    deployEnv.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL ||
    "";
  const password =
    args.password ||
    process.env.FLOWMIND_BENCH_PASSWORD ||
    process.env.FLOWMIND_TEST_PASSWORD ||
    deployEnv.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD ||
    "";

  if (!identifier || !password) {
    throw new Error(
      "Missing login credentials. Set --identifier/--password or FLOWMIND_BENCH_IDENTIFIER/FLOWMIND_BENCH_PASSWORD."
    );
  }

  const streamTimeoutMs = asNumber(
    args["stream-timeout-ms"] || process.env.FLOWMIND_BENCH_STREAM_TIMEOUT_MS,
    DEFAULT_STREAM_TIMEOUT_MS
  );
  const healthTimeoutMs = asNumber(
    args["health-timeout-ms"] || process.env.FLOWMIND_BENCH_HEALTH_TIMEOUT_MS,
    DEFAULT_HEALTH_TIMEOUT_MS
  );

  const requestedScenarioIds = resolveScenarioIds(args.scenarios);
  const scenarioModules = await Promise.all(
    requestedScenarioIds.map(async (scenarioId) => {
      const loader = SCENARIO_LOADERS[scenarioId];
      if (!loader) {
        throw new Error(
          `Unknown scenario: ${scenarioId}. Available scenarios: ${Object.keys(SCENARIO_LOADERS).join(", ")}`
        );
      }
      const mod = await loader();
      const scenario = mod.default || mod.scenario || mod[`${scenarioId}Scenario`];
      if (!scenario || typeof scenario.run !== "function") {
        throw new Error(`Scenario module for "${scenarioId}" is invalid.`);
      }
      return scenario;
    })
  );

  const startedAt = new Date().toISOString();
  const scenarioResults = [];
  let mainError = null;

  try {
    if (shouldStartDocker) {
      await dockerComposeUp({
        composeFile: COMPOSE_FILE,
        envFile: COMPOSE_ENV,
        build: shouldBuildImages,
      });
    }

    await waitForHealth(`${apiBaseUrl}/api/health`, healthTimeoutMs);

    const client = new FlowMindBenchmarkClient({
      apiBaseUrl,
      identifier,
      password,
      streamTimeoutMs,
    });
    await client.login();

    for (const scenario of scenarioModules) {
      const scenarioStart = Date.now();
      try {
        const data = await scenario.run({
          rootDir: ROOT_DIR,
          client,
          streamTimeoutMs,
        });
        const outcome = evaluateScenarioOutcome(data);
        scenarioResults.push({
          id: scenario.id,
          name: scenario.name,
          ok: outcome.ok,
          failedChecks: outcome.failedChecks,
          durationMs: Date.now() - scenarioStart,
          data,
        });
      } catch (error) {
        scenarioResults.push({
          id: scenario.id,
          name: scenario.name,
          ok: false,
          durationMs: Date.now() - scenarioStart,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      startedAt,
      completedAt: new Date().toISOString(),
      apiBaseUrl,
      docker: {
        startedByBenchmark: shouldStartDocker,
        buildImages: shouldBuildImages,
        stoppedByBenchmark: shouldDockerDown,
      },
      scenarios: scenarioResults,
      summary: {
        requested: scenarioResults.length,
        passed: scenarioResults.filter((item) => item.ok).length,
        failed: scenarioResults.filter((item) => !item.ok).length,
      },
    };

    await fsp.mkdir(DEFAULT_RESULTS_DIR, { recursive: true });
    const outputPath = path.resolve(
      args.output || path.join(DEFAULT_RESULTS_DIR, `benchmark-${formatUtcForFile(new Date())}.json`)
    );
    await fsp.writeFile(outputPath, JSON.stringify(report, null, 2), "utf8");

    const failed = report.summary.failed;
    console.log(`Benchmark report written to: ${outputPath}`);
    console.log(`Scenarios: ${report.summary.requested}, passed: ${report.summary.passed}, failed: ${failed}`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    mainError = error instanceof Error ? error : new Error(String(error));
  } finally {
    if (shouldDockerDown) {
      try {
        await dockerComposeDown({
          composeFile: COMPOSE_FILE,
          envFile: COMPOSE_ENV,
        });
      } catch (cleanupError) {
        const cleanupMessage = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        if (mainError) {
          mainError = new Error(`${mainError.message}\nDocker cleanup failed: ${cleanupMessage}`);
        } else {
          mainError = new Error(`Docker cleanup failed: ${cleanupMessage}`);
        }
      }
    }
  }

  if (mainError) {
    throw mainError;
  }
}

class FlowMindBenchmarkClient {
  constructor({ apiBaseUrl, identifier, password, streamTimeoutMs }) {
    this.apiBaseUrl = apiBaseUrl;
    this.identifier = identifier;
    this.password = password;
    this.streamTimeoutMs = streamTimeoutMs;
    this.cookieJar = new Map();
  }

  async login() {
    await this.requestJson("/api/auth/login", {
      method: "POST",
      body: {
        identifier: this.identifier,
        password: this.password,
      },
    });
  }

  async uploadDocument(caseId, filePath) {
    const filename = path.basename(filePath);
    const buffer = await fsp.readFile(filePath);
    const base64Content = buffer.toString("base64");
    return this.requestJson(`/api/v1/cases/${encodeURIComponent(caseId)}/documents`, {
      method: "POST",
      body: { filename, base64Content },
    });
  }

  async fetchSessionMessages(sessionId) {
    return this.requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "GET",
    });
  }

  async runLegalStream({ query, caseId, sessionId, timeoutMs }) {
    const qs = new URLSearchParams();
    qs.set("q", query);
    if (caseId) qs.set("caseId", caseId);
    if (sessionId) qs.set("sessionId", sessionId);

    const controller = new AbortController();
    const abortMs = timeoutMs || this.streamTimeoutMs;
    const timer = setTimeout(() => controller.abort(), abortMs);
    let response;

    try {
      const headers = this.buildHeaders();
      headers.set("Accept", "text/event-stream");
      response = await fetch(`${this.apiBaseUrl}/api/v1/legal/stream?${qs.toString()}`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      if (error && error.name === "AbortError") {
        throw new Error(`SSE timeout after ${abortMs} ms`);
      }
      throw error;
    }

    this.captureCookies(response.headers);

    if (!response.ok || !response.body) {
      clearTimeout(timer);
      const raw = await response.text().catch(() => "");
      throw new Error(`SSE request failed: ${response.status} ${response.statusText} ${raw}`.trim());
    }

    const headerSessionId = response.headers.get("x-session-id");
    let resolvedSessionId = headerSessionId || sessionId || null;
    const events = [];
    const eventTypeCount = {};
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sawDone = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";

        for (const chunk of chunks) {
          const line = chunk
            .split("\n")
            .map((item) => item.trim())
            .find((item) => item.startsWith("data:"));
          if (!line) continue;
          const payload = line.slice("data:".length).trim();
          if (!payload) continue;

          let event;
          try {
            event = JSON.parse(payload);
          } catch {
            continue;
          }

          events.push(event);
          const eventType = String(event.type || "unknown");
          eventTypeCount[eventType] = (eventTypeCount[eventType] || 0) + 1;

          if (eventType === "session_created" && event?.data?.sessionId) {
            resolvedSessionId = String(event.data.sessionId);
          }
          if (eventType === "done") {
            sawDone = true;
          }
        }
      }
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error(`SSE timeout after ${abortMs} ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }

    return {
      ok: sawDone,
      sessionId: resolvedSessionId,
      eventTypeCount,
      events,
    };
  }

  async requestJson(pathname, options = {}) {
    const response = await fetch(`${this.apiBaseUrl}${pathname}`, {
      method: options.method || "GET",
      headers: this.buildHeaders(options.body !== undefined),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    this.captureCookies(response.headers);
    const raw = await response.text();
    const json = raw ? safeJson(raw) : null;
    if (!response.ok) {
      const message =
        (json && (json.error || json.message)) || `${response.status} ${response.statusText}`;
      throw new Error(String(message));
    }
    return json;
  }

  buildHeaders(withJson = false) {
    const headers = new Headers();
    headers.set("Accept", "application/json");
    if (withJson) {
      headers.set("Content-Type", "application/json");
    }
    const cookie = [...this.cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) {
      headers.set("Cookie", cookie);
    }
    return headers;
  }

  captureCookies(headers) {
    const setCookies = typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")]
        : [];

    for (const item of setCookies) {
      if (!item) continue;
      const pair = item.split(";", 1)[0];
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      this.cookieJar.set(name, value);
    }
  }
}

async function dockerComposeUp({ composeFile, envFile, build }) {
  const args = [
    "compose",
    ...(fs.existsSync(envFile) ? ["--env-file", envFile] : []),
    "-f",
    composeFile,
    "up",
    "-d",
    ...(build ? ["--build"] : []),
  ];
  await runProcess("docker", args, { cwd: ROOT_DIR, stdio: "inherit" });
}

async function dockerComposeDown({ composeFile, envFile }) {
  const args = [
    "compose",
    ...(fs.existsSync(envFile) ? ["--env-file", envFile] : []),
    "-f",
    composeFile,
    "down",
  ];
  await runProcess("docker", args, { cwd: ROOT_DIR, stdio: "inherit" });
}

async function waitForHealth(url, timeoutMs) {
  const started = Date.now();
  let lastError = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { method: "GET" });
      if (response.ok) {
        return;
      }
      lastError = `status=${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(2000);
  }
  throw new Error(`Health check timeout for ${url}, last error: ${lastError}`);
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT_DIR,
      stdio: options.stdio || "inherit",
      shell: false,
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} failed with exit code ${code}`));
    });
  });
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith("--")) continue;
    const key = raw.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = "true";
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

function printUsage() {
  const lines = [
    "FlowMind benchmark runner",
    "",
    "Usage:",
    "  node ./scripts/benchmark-flowmind.mjs [options]",
    "",
    "Options:",
    "  --scenarios translation,oa    Scenario list. Default: all",
    "  --api-base-url URL           API base url. Default: http://127.0.0.1:4300",
    "  --identifier EMAIL_OR_PHONE  Login identifier",
    "  --password PASSWORD          Login password",
    "  --output PATH                Output json path",
    "  --no-docker-up               Do not start docker compose",
    "  --no-build                   Start docker without --build",
    "  --docker-down                Run docker compose down at end",
    "  --health-timeout-ms N        Health wait timeout in milliseconds",
    "  --stream-timeout-ms N        SSE timeout per scenario in milliseconds",
    "  --help                       Print help",
  ];
  console.log(lines.join("\n"));
}

function resolveScenarioIds(raw) {
  const all = Object.keys(SCENARIO_LOADERS);
  if (!raw || raw === "all") {
    return all;
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function loadDotEnvSafe(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = await fsp.readFile(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const out = {};
  for (const line of lines) {
    const cleaned = line.trim();
    if (!cleaned || cleaned.startsWith("#")) continue;
    const eqIndex = cleaned.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = cleaned.slice(0, eqIndex).trim();
    let value = cleaned.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function evaluateScenarioOutcome(data) {
  const checks =
    data && typeof data === "object" && data.checks && typeof data.checks === "object"
      ? data.checks
      : {};

  const failedChecks = [];
  if (data?.stream?.ok !== true) {
    failedChecks.push("streamOk");
  }

  for (const [key, value] of Object.entries(checks)) {
    if (typeof value !== "boolean") {
      failedChecks.push(`${key}:nonBoolean`);
      continue;
    }
    if (!value) {
      failedChecks.push(key);
    }
  }

  return {
    ok: failedChecks.length === 0,
    failedChecks,
  };
}

function asNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function isTrueFlag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

function formatUtcForFile(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
