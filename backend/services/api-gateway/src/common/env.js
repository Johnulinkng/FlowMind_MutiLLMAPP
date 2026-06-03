"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.corsOrigins = exports.env = void 0;
const zod_1 = require("zod");
function readBoolean(value, fallback) {
    if (value === undefined || value === "") {
        return fallback;
    }
    return /^(1|true|yes|on)$/i.test(value.trim());
}
const schema = zod_1.z.object({
    NODE_ENV: zod_1.z.string().default("development"),
    PORT: zod_1.z.coerce.number().default(4300),
    FLOWMIND_APP_TITLE: zod_1.z.string().default("FlowMind Control Plane"),
    FLOWMIND_STAGE: zod_1.z.string().default("development"),
    FLOWMIND_CORS_ORIGIN: zod_1.z.string().default("http://127.0.0.1:3000,http://localhost:3000"),
    FLOWMIND_ALLOW_REGISTRATION: zod_1.z.string().optional(),
    FLOWMIND_SECURE_COOKIES: zod_1.z.string().optional(),
    FLOWMIND_COOKIE_DOMAIN: zod_1.z.string().optional(),
    FLOWMIND_COOKIE_SAME_SITE: zod_1.z.enum(["lax", "strict", "none"]).default("lax"),
    MONGODB_URI: zod_1.z.string().default("mongodb://127.0.0.1:27017"),
    MONGODB_DB_NAME: zod_1.z.string().default("flowmind_platform"),
    SESSION_SECRET: zod_1.z.string().default("change-this-session-secret"),
    FLOWMIND_BOOTSTRAP_ADMIN_EMAIL: zod_1.z.string().optional(),
    FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD: zod_1.z.string().optional(),
    FLOWMIND_BOOTSTRAP_ADMIN_PHONE: zod_1.z.string().optional(),
    FLOWMIND_BOOTSTRAP_ADMIN_NAME: zod_1.z.string().default("FlowMind Admin"),
    AGENT_SERVICE_HOST: zod_1.z.string().default("127.0.0.1"),
    AGENT_SERVICE_PORT: zod_1.z.coerce.number().default(4501),
    LITELLM_PROXY_BASE_URL: zod_1.z.string().optional(),
    LITELLM_MASTER_KEY: zod_1.z.string().optional(),
    GEMINI_API_KEY: zod_1.z.string().optional(),
    ARK_API_KEY: zod_1.z.string().optional(),
    DOCUMENT_OCR_PROVIDER: zod_1.z.enum(["gemini", "ark"]).default("gemini"),
    ALIYUN_ACCESS_KEY_ID: zod_1.z.string().optional(),
    ALIYUN_ACCESS_KEY_SECRET: zod_1.z.string().optional(),
    ALIYUN_SMS_SIGN_NAME: zod_1.z.string().default("深圳流思数字科技"),
    ALIYUN_SMS_TEMPLATE_CODE: zod_1.z.string().default("SMS_505705005")
});
const parsed = schema.parse(process.env);
exports.env = {
    ...parsed,
    allowRegistration: readBoolean(parsed.FLOWMIND_ALLOW_REGISTRATION, true),
    secureCookies: readBoolean(parsed.FLOWMIND_SECURE_COOKIES, parsed.NODE_ENV === "production" || parsed.FLOWMIND_COOKIE_SAME_SITE === "none"),
    cookieDomain: parsed.FLOWMIND_COOKIE_DOMAIN?.trim() || undefined,
    bootstrapAdmin: parsed.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL?.trim() &&
        parsed.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD?.trim()
        ? {
            email: parsed.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase(),
            password: parsed.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD,
            phone: parsed.FLOWMIND_BOOTSTRAP_ADMIN_PHONE?.trim() || "",
            displayName: parsed.FLOWMIND_BOOTSTRAP_ADMIN_NAME.trim() || "FlowMind Admin"
        }
        : null
};
exports.corsOrigins = exports.env.FLOWMIND_CORS_ORIGIN.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
