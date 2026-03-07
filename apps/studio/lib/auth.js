const crypto = require("node:crypto");

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

function normalizeIdentifier(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    throw new Error("请输入邮箱或中国大陆手机号。");
  }

  const email = raw.toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { kind: "email", email, phone: null, display: email };
  }

  const digits = raw.replace(/\s+/g, "").replace(/^\+?86/, "");
  if (/^1[3-9]\d{9}$/.test(digits)) {
    return { kind: "phone", email: null, phone: digits, display: digits };
  }

  throw new Error("账号格式不正确，请输入邮箱或中国大陆手机号。");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const secret = String(password || "");
  if (secret.length < 8) {
    throw new Error("密码至少需要 8 位。");
  }

  const hash = crypto.scryptSync(secret, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  const candidate = crypto.scryptSync(String(password || ""), salt, 64);
  const expected = Buffer.from(hash, "hex");
  return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

function createSessionToken(user, secret, ttlMs = SESSION_TTL_MS) {
  const payload = {
    uid: user.id,
    role: user.role,
    name: user.displayName,
    exp: Date.now() + ttlMs
  };
  const encoded = toBase64Url(JSON.stringify(payload));
  const signature = sign(encoded, secret);
  return `${encoded}.${signature}`;
}

function verifySessionToken(token, secret) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return null;
  }

  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) {
    return null;
  }

  const expected = sign(encoded, secret);
  if (!safeEqual(signature, expected)) {
    return null;
  }

  try {
    const payload = JSON.parse(fromBase64Url(encoded));
    if (!payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  const raw = String(cookieHeader || "");
  for (const part of raw.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (!name) {
      continue;
    }
    cookies[name] = decodeURIComponent(valueParts.join("="));
  }
  return cookies;
}

function serializeCookie(name, value, options = {}) {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    segments.push(`Max-Age=${options.maxAge}`);
  }
  if (options.httpOnly !== false) {
    segments.push("HttpOnly");
  }
  segments.push(`Path=${options.path || "/"}`);
  segments.push(`SameSite=${options.sameSite || "Lax"}`);
  if (options.secure) {
    segments.push("Secure");
  }
  return segments.join("; ");
}

function createSessionCookie(token, secure) {
  return serializeCookie("flowmind_session", token, {
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    secure
  });
}

function clearSessionCookie(secure) {
  return serializeCookie("flowmind_session", "", {
    maxAge: 0,
    secure
  });
}

function sanitizeUser(user) {
  if (!user) {
    return null;
  }

  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email || "",
    phone: user.phone || "",
    role: user.role,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null
  };
}

function sign(encoded, secret) {
  return crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function toBase64Url(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function fromBase64Url(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

module.exports = {
  SESSION_TTL_MS,
  clearSessionCookie,
  createSessionCookie,
  createSessionToken,
  hashPassword,
  normalizeIdentifier,
  parseCookies,
  sanitizeUser,
  verifyPassword,
  verifySessionToken
};
