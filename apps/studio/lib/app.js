const path = require("node:path");

const {
  clearSessionCookie,
  createSessionCookie,
  createSessionToken,
  hashPassword,
  normalizeIdentifier,
  parseCookies,
  sanitizeUser,
  verifyPassword,
  verifySessionToken
} = require("./auth");
const { buildAdminDashboard, buildUserDashboard, buildUserInspector } = require("./analytics");
const {
  buildPromptPreview,
  checkGatewayHealth,
  dispatchGatewayRequest,
  extractAssistantText,
  extractErrorMessage,
  normalizeUsage
} = require("./gateway");
const { loadModels, findModel } = require("./models");
const { ROOT_DIR, loadEnvFiles, readConfig } = require("./env");
const { createStore } = require("./store");
const { createId, parsePositiveInteger, readJsonBody, sendJson, serveStaticFile } = require("./utils");

loadEnvFiles();

const PUBLIC_DIR = path.join(ROOT_DIR, "public");

let appPromise;

function createNodeHandler() {
  return async (req, res) => {
    try {
      const app = await getApp();
      await handleRequest(app, req, res);
    } catch (error) {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : "Unexpected server error"
      });
    }
  };
}

async function getApp() {
  if (!appPromise) {
    appPromise = bootstrapApp().catch((error) => {
      appPromise = null;
      throw error;
    });
  }
  return appPromise;
}

async function bootstrapApp() {
  const config = readConfig();
  const store = await createStore({
    uri: config.mongoUri,
    dbName: config.mongoDbName
  });
  const models = loadModels(ROOT_DIR);

  if (config.bootstrapAdmin) {
    await ensureBootstrapAdmin(store, config.bootstrapAdmin);
  }

  return {
    config,
    store,
    models
  };
}

async function handleRequest(app, req, res) {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/api/meta") {
    return sendJson(res, 200, {
      appTitle: app.config.appTitle,
      storageMode: app.store.mode,
      allowRegistration: app.config.allowRegistration,
      proxyBaseUrlConfigured: Boolean(app.config.litellmProxyBaseUrl)
    });
  }

  if (req.method === "GET" && url.pathname === "/api/models") {
    return sendJson(res, 200, {
      models: app.models.map((model) => ({
        id: model.id,
        label: model.label,
        provider: model.provider,
        description: model.description,
        supportsImage: model.supportsImage,
        supportsSearch: model.supportsSearch
      }))
    });
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    const health = await checkGatewayHealth({
      baseUrl: app.config.litellmProxyBaseUrl,
      masterKey: app.config.litellmMasterKey,
      models: app.models
    });
    return sendJson(res, health.status, {
      ok: health.ok,
      modelStatuses: health.modelStatuses,
      error: health.error || "",
      payload: health.payload
    });
  }

  if (req.method === "GET" && url.pathname === "/api/session") {
    const user = await getCurrentUser(req, app);
    return sendJson(res, 200, {
      user: sanitizeUser(user),
      storageMode: app.store.mode
    });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/register") {
    if (!app.config.allowRegistration) {
      return sendJson(res, 403, { error: "当前环境未开放注册。" });
    }
    const body = await readJsonBody(req);
    return handleRegister(app, res, body);
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readJsonBody(req);
    return handleLogin(app, res, body);
  }

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    return sendJson(
      res,
      200,
      { ok: true },
      {
        "Set-Cookie": clearSessionCookie(app.config.secureCookies)
      }
    );
  }

  if (req.method === "GET" && url.pathname === "/api/me/dashboard") {
    const user = await requireUser(req, res, app);
    if (!user) {
      return;
    }
    const days = parsePositiveInteger(url.searchParams.get("days"), 14);
    const logs = await app.store.listUsageLogs({ userId: user.id });
    return sendJson(res, 200, buildUserDashboard({ user, logs, models: app.models, days }));
  }

  if (req.method === "GET" && url.pathname === "/api/admin/dashboard") {
    const user = await requireAdmin(req, res, app);
    if (!user) {
      return;
    }
    const days = parsePositiveInteger(url.searchParams.get("days"), 30);
    const [users, logs] = await Promise.all([app.store.listUsers(), app.store.listUsageLogs()]);
    return sendJson(res, 200, buildAdminDashboard({ users, logs, models: app.models, days }));
  }

  const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (req.method === "GET" && adminUserMatch) {
    const currentUser = await requireAdmin(req, res, app);
    if (!currentUser) {
      return;
    }

    const targetUser = await app.store.findUserById(adminUserMatch[1]);
    if (!targetUser) {
      return sendJson(res, 404, { error: "用户不存在。" });
    }

    const days = parsePositiveInteger(url.searchParams.get("days"), 30);
    const logs = await app.store.listUsageLogs({ userId: targetUser.id });
    return sendJson(res, 200, buildUserInspector({ user: targetUser, logs, models: app.models, days }));
  }

  if (req.method === "POST" && url.pathname === "/api/chat") {
    const user = await requireUser(req, res, app);
    if (!user) {
      return;
    }
    const body = await readJsonBody(req);
    return handleChat(app, res, user, body);
  }

  if (req.method === "GET") {
    if (serveStaticFile(PUBLIC_DIR, url.pathname, res)) {
      return;
    }
    if (serveStaticFile(PUBLIC_DIR, "/index.html", res)) {
      return;
    }
  }

  return sendJson(res, 404, { error: "Not found" });
}

async function handleRegister(app, res, body) {
  const displayName = String(body.displayName || "").trim();
  const password = String(body.password || "");
  const identifier = normalizeIdentifier(body.identifier);

  if (!displayName) {
    return sendJson(res, 400, { error: "请输入显示名称。" });
  }

  const existing = await app.store.findUserByIdentifier(identifier);
  if (existing) {
    return sendJson(res, 409, { error: "该邮箱或手机号已经存在。" });
  }

  const passwordRecord = hashPassword(password);
  const user = {
    id: createId("user"),
    email: identifier.email,
    phone: identifier.phone,
    displayName,
    role: "user",
    passwordSalt: passwordRecord.salt,
    passwordHash: passwordRecord.hash,
    createdAt: new Date().toISOString(),
    lastLoginAt: null
  };

  try {
    await app.store.createUser(user);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return sendJson(res, 409, { error: "该邮箱或手机号已经存在。" });
    }
    throw error;
  }
  return sendJson(res, 201, { ok: true, message: "注册成功。" });
}

async function handleLogin(app, res, body) {
  const identifier = normalizeIdentifier(body.identifier);
  const password = String(body.password || "");
  const user = await app.store.findUserByIdentifier(identifier);

  if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
    return sendJson(res, 401, { error: "账号或密码错误。" });
  }

  const lastLoginAt = new Date().toISOString();
  await app.store.updateUser(user.id, { lastLoginAt });
  const freshUser = await app.store.findUserById(user.id);
  const token = createSessionToken(freshUser, app.config.sessionSecret);

  return sendJson(
    res,
    200,
    {
      ok: true,
      user: sanitizeUser(freshUser)
    },
    {
      "Set-Cookie": createSessionCookie(token, app.config.secureCookies)
    }
  );
}

async function handleChat(app, res, user, body) {
  const model = findModel(app.models, body.model);
  if (!model) {
    return sendJson(res, 400, { error: "未知模型 ID。" });
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const imageDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl : "";
  const imageDetail = typeof body.imageDetail === "string" ? body.imageDetail : "auto";
  const useWebSearch = body.useWebSearch === true;

  if (!prompt && !imageDataUrl) {
    return sendJson(res, 400, { error: "请至少输入文本或上传一张图片。" });
  }

  if (imageDataUrl && !model.supportsImage) {
    return sendJson(res, 400, { error: `${model.label} 当前不支持图片输入。` });
  }

  if (useWebSearch && !model.supportsSearch) {
    return sendJson(res, 400, { error: `${model.label} 当前不支持联网搜索。` });
  }

  const startedAt = Date.now();
  const gatewayResponse = await dispatchGatewayRequest({
    baseUrl: app.config.litellmProxyBaseUrl,
    masterKey: app.config.litellmMasterKey,
    model,
    prompt,
    imageDataUrl,
    imageDetail,
    useWebSearch
  });
  const durationMs = Date.now() - startedAt;
  const usage = normalizeUsage(gatewayResponse.json);
  const error = gatewayResponse.ok
    ? ""
    : extractErrorMessage(gatewayResponse.json, gatewayResponse.raw);

  await app.store.appendUsage({
    id: createId("usage"),
    userId: user.id,
    userLabel: user.displayName,
    modelId: model.id,
    provider: model.provider,
    createdAt: new Date().toISOString(),
    success: gatewayResponse.ok,
    durationMs,
    useWebSearch,
    hasImage: Boolean(imageDataUrl),
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    responseCost: gatewayResponse.responseCost,
    promptPreview: buildPromptPreview(prompt, imageDataUrl),
    error
  });

  if (!gatewayResponse.ok) {
    return sendJson(res, gatewayResponse.status, {
      ok: false,
      error,
      durationMs,
      raw: gatewayResponse.json || gatewayResponse.raw
    });
  }

  return sendJson(res, 200, {
    ok: true,
    model: model.label,
    provider: model.provider,
    durationMs,
    usage,
    responseCost: gatewayResponse.responseCost,
    text: extractAssistantText(gatewayResponse.json),
    raw: gatewayResponse.json
  });
}

async function getCurrentUser(req, app) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.flowmind_session;
  const payload = verifySessionToken(token, app.config.sessionSecret);
  if (!payload?.uid) {
    return null;
  }
  return app.store.findUserById(payload.uid);
}

async function requireUser(req, res, app) {
  const user = await getCurrentUser(req, app);
  if (!user) {
    sendJson(res, 401, { error: "请先登录。" });
    return null;
  }
  return user;
}

async function requireAdmin(req, res, app) {
  const user = await requireUser(req, res, app);
  if (!user) {
    return null;
  }
  if (user.role !== "admin") {
    sendJson(res, 403, { error: "需要管理员权限。" });
    return null;
  }
  return user;
}

async function ensureBootstrapAdmin(store, bootstrapAdmin) {
  const existing = await store.findUserByIdentifier({
    email: bootstrapAdmin.email,
    phone: null
  });
  if (existing) {
    return;
  }

  const passwordRecord = hashPassword(bootstrapAdmin.password);
  await store.createUser({
    id: createId("user"),
    email: bootstrapAdmin.email,
    phone: bootstrapAdmin.phone || null,
    displayName: bootstrapAdmin.displayName,
    role: "admin",
    passwordSalt: passwordRecord.salt,
    passwordHash: passwordRecord.hash,
    createdAt: new Date().toISOString(),
    lastLoginAt: null
  });
}

function isDuplicateKeyError(error) {
  return Boolean(error && typeof error === "object" && error.code === 11000);
}

module.exports = {
  createNodeHandler
};
