import fs from "node:fs";
import path from "node:path";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = trimTrailingSlash(args["base-url"] || "http://127.0.0.1:4300");
  const identifier = process.env.FLOWMIND_TEST_IDENTIFIER || "";
  const password = process.env.FLOWMIND_TEST_PASSWORD || "";
  const outputDir = path.resolve("hf_integration/output");
  fs.mkdirSync(outputDir, { recursive: true });

  const jar = new Map();

  const auth = await safeRun(async () => {
    if (!identifier || !password) {
      return { skipped: true, reason: "FLOWMIND_TEST_IDENTIFIER/PASSWORD not set" };
    }
    return requestJson(baseUrl, jar, "/api/auth/login", {
      method: "POST",
      body: { identifier, password }
    });
  });

  const models = await requestJson(baseUrl, jar, "/api/models");
  const chatSupervisor = await safeRun(() =>
    requestJson(baseUrl, jar, "/api/chat", {
      method: "POST",
      body: {
        model: "legal-supervisor",
        prompt: "请用一句话说明合同违约责任。"
      }
    })
  );
  const chatInternlm = await safeRun(() =>
    requestJson(baseUrl, jar, "/api/chat", {
      method: "POST",
      body: {
        model: "internlm-law-7b",
        prompt: "请用一句话说明合同违约责任。"
      }
    })
  );
  const chatUnilaw = await safeRun(() =>
    requestJson(baseUrl, jar, "/api/chat", {
      method: "POST",
      body: {
        model: "unilaw-r1-7b",
        prompt: "请用一句话说明合同违约责任。"
      }
    })
  );
  const chatQwen = await safeRun(() =>
    requestJson(baseUrl, jar, "/api/chat", {
      method: "POST",
      body: {
        model: "qwen-hf-7b",
        prompt: "请用一句话说明合同违约责任。"
      }
    })
  );

  const now = new Date().toISOString().replace(/[:.]/g, "-");
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    auth,
    modelCount: Array.isArray(models?.models) ? models.models.length : 0,
    hasInternlm: Array.isArray(models?.models) && models.models.some((m) => m.id === "internlm-law-7b"),
    hasUnilaw: Array.isArray(models?.models) && models.models.some((m) => m.id === "unilaw-r1-7b"),
    hasQwen: Array.isArray(models?.models) && models.models.some((m) => m.id === "qwen-hf-7b"),
    chatSupervisor,
    chatInternlm,
    chatUnilaw,
    chatQwen
  };

  const jsonPath = path.join(outputDir, `report-${now}.json`);
  const mdPath = path.join(outputDir, `report-${now}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(
    mdPath,
    [
      "# HF Integration Report",
      "",
      `- Date: ${report.generatedAt}`,
      `- Base URL: ${baseUrl}`,
      `- Models count: ${report.modelCount}`,
      `- InternLM alias present: ${report.hasInternlm}`,
      `- Unilaw alias present: ${report.hasUnilaw}`,
      `- Qwen alias present: ${report.hasQwen}`,
      `- Auth check: ${report.auth.ok ? "PASS" : "FAIL"}`,
      `- Chat check (legal-supervisor): ${report.chatSupervisor.ok ? "PASS" : "FAIL"}`,
      `- Chat check (internlm-law-7b): ${report.chatInternlm.ok ? "PASS" : "FAIL"}`,
      `- Chat check (unilaw-r1-7b): ${report.chatUnilaw.ok ? "PASS" : "FAIL"}`,
      `- Chat check (qwen-hf-7b): ${report.chatQwen.ok ? "PASS" : "FAIL"}`
    ].join("\n"),
    "utf8"
  );

  console.log(`JSON report: ${jsonPath}`);
  console.log(`Markdown report: ${mdPath}`);
}

async function safeRun(fn) {
  try {
    const data = await fn();
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function requestJson(baseUrl, jar, pathName, options = {}) {
  const headers = new Headers();
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  if (cookie) headers.set("Cookie", cookie);

  const response = await fetch(`${baseUrl}${pathName}`, {
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });

  const rawSetCookie = response.headers.get("set-cookie");
  if (rawSetCookie) {
    const [pair] = rawSetCookie.split(";", 1);
    const idx = pair.indexOf("=");
    if (idx > 0) jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }

  const text = await response.text();
  const json = text ? safeJson(text) : {};
  if (!response.ok) {
    throw new Error(json?.error || json?.message || `${response.status} ${response.statusText}`);
  }
  return json;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const val = argv[i + 1];
    if (!val || val.startsWith("--")) out[key] = "true";
    else {
      out[key] = val;
      i += 1;
    }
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

function trimTrailingSlash(v) {
  return String(v || "").replace(/\/+$/, "");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
