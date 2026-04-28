import { z } from "zod";

function readBoolean(value: string | undefined, fallback: boolean) {
  if (value === undefined || value === "") {
    return fallback;
  }

  return /^(1|true|yes|on)$/i.test(value.trim());
}

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4300),
  FLOWMIND_APP_TITLE: z.string().default("FlowMind Control Plane"),
  FLOWMIND_STAGE: z.string().default("development"),
  FLOWMIND_CORS_ORIGIN: z.string().default("http://127.0.0.1:3000,http://localhost:3000"),
  FLOWMIND_ALLOW_REGISTRATION: z.string().optional(),
  FLOWMIND_SECURE_COOKIES: z.string().optional(),
  FLOWMIND_COOKIE_DOMAIN: z.string().optional(),
  FLOWMIND_COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).default("lax"),
  MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017"),
  MONGODB_DB_NAME: z.string().default("flowmind_platform"),
  SESSION_SECRET: z.string().default("change-this-session-secret"),
  FLOWMIND_BOOTSTRAP_ADMIN_EMAIL: z.string().optional(),
  FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  FLOWMIND_BOOTSTRAP_ADMIN_PHONE: z.string().optional(),
  FLOWMIND_BOOTSTRAP_ADMIN_NAME: z.string().default("FlowMind Admin"),
  AGENT_SERVICE_HOST: z.string().default("127.0.0.1"),
  AGENT_SERVICE_PORT: z.coerce.number().default(4501),
  LITELLM_PROXY_BASE_URL: z.string().optional(),
  LITELLM_MASTER_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  ARK_API_KEY: z.string().optional(),
  DOCUMENT_OCR_PROVIDER: z.enum(["gemini", "ark"]).default("gemini"),
  ALIYUN_ACCESS_KEY_ID: z.string().optional(),
  ALIYUN_ACCESS_KEY_SECRET: z.string().optional(),
  ALIYUN_SMS_SIGN_NAME: z.string().default("深圳流思数字科技"),
  ALIYUN_SMS_TEMPLATE_CODE: z.string().default("SMS_505705005")
});

const parsed = schema.parse(process.env);

export const env = {
  ...parsed,
  allowRegistration: readBoolean(parsed.FLOWMIND_ALLOW_REGISTRATION, true),
  secureCookies: readBoolean(
    parsed.FLOWMIND_SECURE_COOKIES,
    parsed.NODE_ENV === "production" || parsed.FLOWMIND_COOKIE_SAME_SITE === "none"
  ),
  cookieDomain: parsed.FLOWMIND_COOKIE_DOMAIN?.trim() || undefined,
  bootstrapAdmin:
    parsed.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL?.trim() &&
    parsed.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD?.trim()
      ? {
          email: parsed.FLOWMIND_BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase(),
          password: parsed.FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD,
          phone: parsed.FLOWMIND_BOOTSTRAP_ADMIN_PHONE?.trim() || "",
          displayName: parsed.FLOWMIND_BOOTSTRAP_ADMIN_NAME.trim() || "FlowMind Admin"
        }
      : null
};

export const corsOrigins = env.FLOWMIND_CORS_ORIGIN.split(",")
  .map((item) => item.trim())
  .filter(Boolean);
