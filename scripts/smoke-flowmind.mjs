const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WnSUs8AAAAASUVORK5CYII=";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = trimTrailingSlash(args["base-url"] || process.env.FLOWMIND_SMOKE_BASE_URL || "http://127.0.0.1:3000");
  let identifier = args.identifier || process.env.FLOWMIND_SMOKE_IDENTIFIER || "";
  let password = args.password || process.env.FLOWMIND_SMOKE_PASSWORD || "";
  const displayName = args["display-name"] || process.env.FLOWMIND_SMOKE_DISPLAY_NAME || "FlowMind Smoke";

  if ((identifier && !password) || (!identifier && password)) {
    throw new Error("Provide both identifier and password for smoke auth, or leave both empty.");
  }

  const jar = new Map();

  console.log(`Smoke base URL: ${baseUrl}`);

  const meta = await requestJson(baseUrl, jar, "/api/meta");
  const modelsPayload = await requestJson(baseUrl, jar, "/api/models");
  const health = await requestJson(baseUrl, jar, "/api/health");

  console.log(`Stage: ${meta.stage || "unknown"}`);
  console.log(`Registration allowed: ${meta.allowRegistration ? "yes" : "no"}`);
  console.log(`Services healthy: ${(health.services || []).filter((service) => service.state === "healthy").length}/${(health.services || []).length}`);

  const models = Array.isArray(modelsPayload.models) ? modelsPayload.models : [];
  if (models.length === 0) {
    throw new Error("Smoke test stopped because /api/models returned an empty catalog.");
  }

  if (!identifier && !password) {
    if (!meta.allowRegistration) {
      throw new Error(
        "Registration is disabled and no smoke credentials were provided. Set FLOWMIND_SMOKE_IDENTIFIER and FLOWMIND_SMOKE_PASSWORD."
      );
    }

    identifier = `smoke-${Date.now()}@example.com`;
    password = "FlowMind!234";

    await requestJson(baseUrl, jar, "/api/auth/register", {
      method: "POST",
      body: {
        displayName,
        identifier,
        password
      }
    });

    console.log(`Registered smoke user: ${identifier}`);
  }

  await requestJson(baseUrl, jar, "/api/auth/login", {
    method: "POST",
    body: {
      identifier,
      password
    }
  });

  const session = await requestJson(baseUrl, jar, "/api/session");
  if (!session.user) {
    throw new Error("Smoke login succeeded without a session user.");
  }

  console.log(`Authenticated as: ${session.user.displayName} (${session.user.role})`);

  const results = [];
  for (const model of models) {
    results.push(await runChatSmoke(baseUrl, jar, model, "plain", {
      prompt: `Smoke test plain chat for ${model.id}. Reply with the model id and ok.`
    }));

    if (model.supportsSearch) {
      results.push(await runChatSmoke(baseUrl, jar, model, "search", {
        prompt: `Smoke test web search for ${model.id}. Give one short factual sentence.`,
        useWebSearch: true
      }));
    }

    if (model.supportsImage) {
      results.push(await runChatSmoke(baseUrl, jar, model, "image", {
        prompt: `Smoke test image input for ${model.id}. Describe the image in one short sentence.`,
        imageDataUrl: TINY_PNG_DATA_URL,
        imageDetail: "auto"
      }));
    }
  }

  console.log("");
  console.log("Smoke summary:");
  for (const result of results) {
    console.log(`- ${result.modelId} [${result.kind}] ${result.durationMs} ms`);
  }
}

async function runChatSmoke(baseUrl, jar, model, kind, payload) {
  const response = await requestJson(baseUrl, jar, "/api/chat", {
    method: "POST",
    body: {
      model: model.id,
      prompt: "",
      useWebSearch: false,
      ...payload
    }
  });

  if (!response.ok) {
    throw new Error(`${model.id} ${kind} smoke failed: ${response.error || "unknown error"}`);
  }

  console.log(`PASS ${model.id} [${kind}]`);

  return {
    modelId: model.id,
    kind,
    durationMs: response.durationMs || 0
  };
}

async function requestJson(baseUrl, jar, path, options = {}) {
  const url = `${baseUrl}${path}`;
  const headers = new Headers(options.headers || {});

  if (options.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const cookieHeader = serializeCookies(jar);
  if (cookieHeader) {
    headers.set("Cookie", cookieHeader);
  }

  let response;

  try {
    response = await fetch(url, {
      method: options.method || "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual"
    });
  } catch (error) {
    throw new Error(`Unable to reach ${url}. Start the stack first or provide a reachable --base-url.`);
  }

  storeCookies(jar, response);

  const text = await response.text();
  const json = text ? safeJson(text) : {};

  if (!response.ok) {
    const message =
      json?.error ||
      json?.message ||
      json?.detail?.error ||
      `${response.status} ${response.statusText}` ||
      "request failed";
    throw new Error(`${path} failed: ${message}`);
  }

  return json;
}

function parseArgs(argv) {
  const result = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      continue;
    }

    const key = token.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      result[key] = "true";
      continue;
    }

    result[key] = next;
    index += 1;
  }

  return result;
}

function storeCookies(jar, response) {
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")]
        : [];

  for (const rawCookie of cookies) {
    if (!rawCookie) {
      continue;
    }

    const [pair] = rawCookie.split(";", 1);
    const separatorIndex = pair.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const name = pair.slice(0, separatorIndex).trim();
    const value = pair.slice(separatorIndex + 1).trim();
    jar.set(name, value);
  }
}

function serializeCookies(jar) {
  return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
