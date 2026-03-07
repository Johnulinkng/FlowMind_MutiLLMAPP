const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");

let loaded = false;

function loadEnvFiles() {
  if (loaded) {
    return;
  }

  for (const name of [".env.local", ".env"]) {
    loadEnv(path.join(ROOT_DIR, name));
  }

  loaded = true;
}

function readConfig() {
  loadEnvFiles();

  return {
    rootDir: ROOT_DIR,
    port: readNumber("PORT", 4173),
    appTitle: process.env.FLOWMIND_APP_TITLE || "FlowMind Multi-LLM Console",
    allowRegistration: readBoolean("FLOWMIND_ALLOW_REGISTRATION", true),
    mongoUri: required("MONGODB_URI"),
    mongoDbName: process.env.MONGODB_DB_NAME || "flowmind_studio",
    sessionSecret: required("SESSION_SECRET"),
    litellmProxyBaseUrl: trimTrailingSlash(required("LITELLM_PROXY_BASE_URL")),
    litellmMasterKey: required("LITELLM_MASTER_KEY"),
    bootstrapAdmin: readBootstrapAdmin(),
    secureCookies: readBoolean(
      "FLOWMIND_SECURE_COOKIES",
      process.env.VERCEL === "1" || process.env.NODE_ENV === "production"
    )
  };
}

function readBootstrapAdmin() {
  const email = String(process.env.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD || "");
  const phone = String(process.env.FLOWMIND_BOOTSTRAP_ADMIN_PHONE || "").trim();
  const displayName = String(process.env.FLOWMIND_BOOTSTRAP_ADMIN_NAME || "FlowMind Admin").trim();

  if (!email || !password) {
    return null;
  }

  return {
    email,
    password,
    phone,
    displayName
  };
}

function required(key) {
  const value = String(process.env[key] || "").trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function readBoolean(key, fallback) {
  const raw = process.env[key];
  if (raw === undefined) {
    return fallback;
  }
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

function readNumber(key, fallback) {
  const raw = process.env[key];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number.parseInt(String(raw), 10);
  return Number.isFinite(value) ? value : fallback;
}

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    const value = stripQuotes(trimmed.slice(separator + 1).trim());
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function stripQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

module.exports = {
  ROOT_DIR,
  loadEnvFiles,
  readConfig
};
