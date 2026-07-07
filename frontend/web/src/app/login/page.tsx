"use client";

import React, { useEffect, useState, type FormEvent } from "react";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useI18n } from "@/components/providers/i18n-provider";

import { Eye, EyeOff } from "lucide-react";

type AuthMode = "login" | "register" | "reset";
type LoginMethod = "code" | "password";
type ErrorField = "phone" | "code" | "password" | "form";
type FieldErrors = Partial<Record<ErrorField, string>>;

const ERROR_COPY = {
  phoneRequired: "请输入手机号",
  phoneInvalid: "请输入正确的11位手机号",
  codeRequired: "请输入验证码",
  codeInvalid: "请输入4位验证码",
  passwordRequired: "请输入密码",
  passwordMin: "密码至少4个字符",
  newPasswordMin: "新密码至少4个字符",
  legalRequired: "请阅读并同意用户协议和隐私政策",
  userNotFound: "用户不存在，请先注册",
  userExists: "该用户已存在，请登录",
  accountOrPasswordWrong: "账号或密码错误",
  accountNeedsPassword: "该账号未设置密码，请使用验证码登录",
  sendCodeFailed: "验证码发送失败，请稍后再试",
  checkPhoneFailed: "检查手机号失败，请稍后重试",
  resetFailed: "密码重置失败",
  loginFailed: "登录失败",
  registerFailed: "注册失败",
};

const authSerif = Cormorant_Garamond({
  subsets: ["latin"],
  variable: "--font-auth-serif",
  weight: ["500", "600", "700"],
});

const authSans = Manrope({
  subsets: ["latin"],
  variable: "--font-auth-sans",
  weight: ["400", "500", "600", "700"],
});

function normalizePhone(value: string) {
  return value.trim().replace(/\s+/g, "").replace(/^\+?86/, "");
}

function isValidPhone(value: string) {
  return /^1[3-9]\d{9}$/.test(value);
}

function isValidCode(value: string) {
  return /^\d{4}$/.test(value);
}

function isSafeInternalNext(value: string | null): value is string {
  return !!value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
}

function resolveNextPath() {
  if (typeof window === "undefined") return "/workbench";
  const next = new URLSearchParams(window.location.search).get("next");
  return isSafeInternalNext(next) ? next : "/workbench";
}

function mapServerError(
  message: string | undefined,
  fallback: string
): { field: ErrorField; message: string; shouldSwitchToRegister?: boolean } {
  const raw = String(message || "").trim();

  if (!raw) {
    return { field: "form", message: fallback };
  }

  if (raw === "请输入手机号") {
    return { field: "phone", message: ERROR_COPY.phoneRequired };
  }

  if (raw.includes("手机号格式") || raw.includes("11位")) {
    return { field: "phone", message: ERROR_COPY.phoneInvalid };
  }

  if (raw === "请输入验证码") {
    return { field: "code", message: ERROR_COPY.codeRequired };
  }

  if (raw.includes("4位验证码")) {
    return { field: "code", message: ERROR_COPY.codeInvalid };
  }

  if (raw.includes("验证码") && (raw.includes("错误") || raw.includes("过期") || raw.includes("超限"))) {
    return { field: "code", message: raw };
  }

  if (raw === "密码错误") {
    return { field: "form", message: ERROR_COPY.accountOrPasswordWrong };
  }

  if (raw.includes("未设置密码")) {
    return { field: "form", message: ERROR_COPY.accountNeedsPassword };
  }

  if (raw.includes("用户不存在") || raw.includes("未注册") || raw.includes("请先注册")) {
    return { field: "form", message: ERROR_COPY.userNotFound, shouldSwitchToRegister: true };
  }

  if (raw.includes("已存在") && raw.includes("请登录")) {
    return { field: "form", message: ERROR_COPY.userExists };
  }

  if (raw.includes("密码至少4个字符")) {
    return { field: "password", message: ERROR_COPY.passwordMin };
  }

  if (raw.includes("新密码至少4个字符")) {
    return { field: "password", message: ERROR_COPY.newPasswordMin };
  }

  return { field: "form", message: raw || fallback };
}

export default function LoginPage() {
  const { messages } = useI18n();
  const text = messages.auth;
  const router = useRouter();

  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("code");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToLegal, setAgreedToLegal] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [codeSending, setCodeSending] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const heroLines = [text.heroLine1, text.heroLine2].filter(Boolean);
  const valueNotes = [text.note1, text.note3, text.note2];

  useEffect(() => {
    let cancelled = false;
    fetch("/api/session", { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json().catch(() => null);
      })
      .then((data) => {
        if (!cancelled && data?.user) {
          router.replace(resolveNextPath());
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [router]);

  function clearAllErrors() {
    setErrors({});
  }

  function setFieldError(field: ErrorField, message: string) {
    setErrors((prev) => ({ ...prev, [field]: message }));
  }

  function clearFieldError(field: ErrorField, clearForm = false) {
    setErrors((prev) => {
      if (!prev[field] && !(clearForm && prev.form)) {
        return prev;
      }
      const next = { ...prev };
      delete next[field];
      if (clearForm) {
        delete next.form;
      }
      return next;
    });
  }

  function applyMappedError(mapped: { field: ErrorField; message: string }) {
    if (mapped.field === "form") {
      setFieldError("form", mapped.message);
      return;
    }
    setFieldError(mapped.field, mapped.message);
  }

  function validatePhoneField(): { ok: true; normalized: string } | { ok: false } {
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setFieldError("phone", ERROR_COPY.phoneRequired);
      return { ok: false };
    }
    if (!isValidPhone(normalized)) {
      setFieldError("phone", ERROR_COPY.phoneInvalid);
      return { ok: false };
    }
    return { ok: true, normalized };
  }

  async function handleSendCode() {
    clearAllErrors();

    const phoneValidation = validatePhoneField();
    if (!phoneValidation.ok) {
      return;
    }

    const normalizedPhone = phoneValidation.normalized;

    if (authMode === "register") {
      try {
        const checkRes = await fetch("/api/auth/check-phone", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ phone: normalizedPhone }),
        });

        const checkData = await checkRes.json().catch(() => ({}));

        if (checkData.ok && checkData.exists) {
          setFieldError("form", ERROR_COPY.userExists);
          setTimeout(() => {
            setAuthMode("login");
          }, 1000);
          return;
        }
      } catch {
        setFieldError("form", ERROR_COPY.checkPhoneFailed);
        return;
      }
    }

    setCodeSending(true);

    try {
      const res = await fetch("/api/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone: normalizedPhone, scene: authMode }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        const mapped = mapServerError(data.message, ERROR_COPY.sendCodeFailed);
        applyMappedError(mapped);
        if (data.needRegister || mapped.shouldSwitchToRegister) {
          if (authMode !== "reset") {
            setTimeout(() => {
              setAuthMode("register");
            }, 2000);
          }
        }
        return;
      }

      setCountdown(60);
      const timer = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err: unknown) {
      const mapped = mapServerError(err instanceof Error ? err.message : "", ERROR_COPY.sendCodeFailed);
      applyMappedError(mapped);
    } finally {
      setCodeSending(false);
    }
  }

  async function handleCodeAuth(e: FormEvent) {
    e.preventDefault();
    clearAllErrors();

    if (authMode === "reset") {
      return handlePasswordReset(e);
    }

    const phoneValidation = validatePhoneField();
    if (!phoneValidation.ok) {
      return;
    }

    if (!code) {
      setFieldError("code", ERROR_COPY.codeRequired);
      return;
    }

    if (!isValidCode(code)) {
      setFieldError("code", ERROR_COPY.codeInvalid);
      return;
    }

    if (authMode === "register" && !agreedToLegal) {
      setFieldError("form", ERROR_COPY.legalRequired);
      return;
    }

    if (authMode === "register" && password && password.length < 4) {
      setFieldError("password", ERROR_COPY.passwordMin);
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          phone: phoneValidation.normalized,
          code,
          displayName: authMode === "register" ? username : undefined,
          password: authMode === "register" ? password : undefined,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const mapped = mapServerError(data.message, authMode === "login" ? ERROR_COPY.loginFailed : ERROR_COPY.registerFailed);
        applyMappedError(mapped);
        return;
      }

      setTimeout(() => {
        setLoading(false);
        router.replace(resolveNextPath());
      }, 1000);
    } catch (err: unknown) {
      const mapped = mapServerError(err instanceof Error ? err.message : "", text.fallbackError);
      applyMappedError(mapped);
    } finally {
      setLoading(false);
    }
  }

  async function handlePasswordReset(e: FormEvent) {
    e.preventDefault();
    clearAllErrors();

    const phoneValidation = validatePhoneField();
    if (!phoneValidation.ok) {
      return;
    }

    if (!code) {
      setFieldError("code", ERROR_COPY.codeRequired);
      return;
    }

    if (!isValidCode(code)) {
      setFieldError("code", ERROR_COPY.codeInvalid);
      return;
    }

    if (!password || password.length < 4) {
      setFieldError("password", ERROR_COPY.newPasswordMin);
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone: phoneValidation.normalized, code, newPassword: password }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const mapped = mapServerError(data.message, ERROR_COPY.resetFailed);
        applyMappedError(mapped);
        return;
      }

      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setAuthMode("login");
        setLoginMethod("password");
      }, 1500);
    } catch (err: unknown) {
      const mapped = mapServerError(err instanceof Error ? err.message : "", ERROR_COPY.resetFailed);
      applyMappedError(mapped);
    } finally {
      setLoading(false);
    }
  }

  async function handlePasswordLogin(e: FormEvent) {
    e.preventDefault();
    clearAllErrors();

    const phoneValidation = validatePhoneField();
    if (!phoneValidation.ok) {
      return;
    }

    if (!password) {
      setFieldError("password", ERROR_COPY.passwordRequired);
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone: phoneValidation.normalized, password }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (data.needRegister) {
          setAuthMode("register");
        }
        const mapped = mapServerError(data.message, ERROR_COPY.loginFailed);
        applyMappedError(mapped);
        if (mapped.shouldSwitchToRegister) {
          setAuthMode("register");
        }
        return;
      }

      if (data.needRegister) {
        setAuthMode("register");
        setFieldError("form", ERROR_COPY.userNotFound);
        return;
      }

      setTimeout(() => {
        setLoading(false);
        router.replace(resolveNextPath());
      }, 1000);
    } catch (err: unknown) {
      const mapped = mapServerError(err instanceof Error ? err.message : "", text.fallbackError);
      applyMappedError(mapped);
    } finally {
      setLoading(false);
    }
  }

  function switchAuthMode(mode: AuthMode) {
    setAuthMode(mode);
    clearAllErrors();
    setCode("");
    setUsername("");
    setPassword("");
    setLoginMethod("code");
    if (mode === "register") {
      setAgreedToLegal(false);
    }
    setShowPassword(false);
  }

  const handleSubmit = authMode === "login" && loginMethod === "password"
    ? handlePasswordLogin
    : handleCodeAuth;

  return (
    <main className={`alma-auth-page ${authSerif.variable} ${authSans.variable}`}>
      <div className="alma-auth-backdrop" aria-hidden="true">
        <span className="alma-auth-orb alma-auth-orb-one" />
        <span className="alma-auth-orb alma-auth-orb-two" />
        <span className="alma-auth-grid" />
      </div>

      <section className="alma-auth-shell">
        <aside className="alma-auth-story">
          <div className="alma-auth-story-inner">
            <div className="alma-auth-brand">
              <div className="logo-mark">FM</div>
              <div>
                <p className="alma-auth-brand-name">FlowMind</p>
                <p className="alma-auth-brand-tag">{text.brandTag}</p>
              </div>
            </div>

            <span className="alma-auth-eyebrow">{text.eyebrow}</span>
            <h1 className="alma-auth-hero">
              {heroLines.map((line, index) => (
                <React.Fragment key={`hero-line-${index}`}>
                  {index > 0 ? <br /> : null}
                  {line}
                </React.Fragment>
              ))}
            </h1>
            <p className="alma-auth-copy">{text.storyCopy}</p>

            <div className="alma-auth-notes">
              {valueNotes.map((note, index) => (
                <div key={`value-note-${index}`} className="alma-auth-note">
                  <span className="alma-auth-note-index">{String(index + 1).padStart(2, "0")}</span>
                  <p>{note}</p>
                </div>
              ))}
            </div>
          </div>
        </aside>

        <section className="alma-auth-panel-wrap">
          <div className="alma-auth-panel">
            <div className="alma-auth-panel-head">
              <p className="alma-auth-kicker">
                {authMode === "login" ? text.loginKicker : authMode === "register" ? text.registerKicker : "找回密码"}
              </p>
              <h2 className="alma-auth-kicker-p">
                {authMode === "login" ? text.loginTitle : authMode === "register" ? text.registerTitle : "重置密码"}
              </h2>
              <p className="alma-auth-subcopy">
                {authMode === "login" ? text.loginSubcopy : authMode === "register" ? text.registerSubcopy : "使用手机号和验证码重置密码。"}
              </p>
            </div>

            {authMode === "login" && (
              <div className="alma-auth-tabs" role="tablist" aria-label="Login method">
                <button
                  id="tab-code"
                  type="button"
                  className={`alma-auth-tab ${loginMethod === "code" ? "active" : ""}`}
                  onClick={() => {
                    clearAllErrors();
                    setLoginMethod("code");
                  }}
                >
                  {text.codeLoginTab}
                </button>
                <button
                  id="tab-password"
                  type="button"
                  className={`alma-auth-tab ${loginMethod === "password" ? "active" : ""}`}
                  onClick={() => {
                    clearAllErrors();
                    setLoginMethod("password");
                  }}
                >
                  {text.passwordLoginTab}
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="alma-auth-form">
              {(authMode === "register" || authMode === "reset" || loginMethod === "code") && (
                <>
                  <label className="alma-auth-field" htmlFor="input-phone">
                    <span>{text.phoneLabel}</span>
                    <div className="alma-auth-phone-row">
                      <input
                        id="input-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value);
                          clearFieldError("phone", true);
                        }}
                        placeholder={text.phonePlaceholder}
                        className="alma-auth-input"
                      />
                      <button
                        type="button"
                        className="alma-auth-code-btn"
                        onClick={handleSendCode}
                        disabled={codeSending || countdown > 0}
                      >
                        {codeSending ? "发送中..." : countdown > 0 ? `${countdown}s` : text.sendCode}
                      </button>
                    </div>
                    {errors.phone ? <p className="alma-auth-field-error">{errors.phone}</p> : null}
                  </label>

                  <label className="alma-auth-field" htmlFor="input-code">
                    <span>{text.codeLabel}</span>
                    <input
                      id="input-code"
                      type="text"
                      value={code}
                      onChange={(e) => {
                        setCode(e.target.value.replace(/\D/g, "").slice(0, 4));
                        clearFieldError("code", true);
                      }}
                      placeholder={text.codePlaceholder}
                      className="alma-auth-input"
                    />
                    {errors.code ? <p className="alma-auth-field-error">{errors.code}</p> : null}
                  </label>
                  {authMode !== "login" && (
                    <>
                      {authMode === "register" && (
                        <label className="alma-auth-field" htmlFor="input-username">
                          <span>{text.usernameLabel}</span>
                          <input
                            id="input-username"
                            type="text"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder={text.usernamePlaceholder}
                            className="alma-auth-input"
                          />
                        </label>
                      )}

                      <label className="alma-auth-field" htmlFor="input-password">
                        <span>{authMode === "reset" ? "新密码 (至少4位)" : `${text.passwordOptional} (至少4位)`}</span>
                        <div style={{ position: "relative" }}>
                          <input
                            id="input-password"
                            type={showPassword ? "text" : "password"}
                            value={password}
                            onChange={(e) => {
                              setPassword(e.target.value);
                              clearFieldError("password", true);
                            }}
                            placeholder={text.passwordPlaceholder}
                            className="alma-auth-input"
                            style={{ paddingRight: "40px" }}
                          />
                          <button
                            type="button"
                            className="password-toggle"
                            onClick={() => setShowPassword(!showPassword)}
                            aria-label="Toggle password visibility"
                          >
                            {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                          </button>
                        </div>
                        {errors.password ? <p className="alma-auth-field-error">{errors.password}</p> : null}
                      </label>
                    </>
                  )}
                </>
              )}

              {authMode === "login" && loginMethod === "password" && (
                <>
                  <label className="alma-auth-field" htmlFor="input-phone-pwd">
                    <span>{text.phoneLabel}</span>
                    <input
                      id="input-phone-pwd"
                      type="tel"
                      value={phone}
                      onChange={(e) => {
                        setPhone(e.target.value);
                        clearFieldError("phone", true);
                      }}
                      placeholder={text.phonePlaceholder}
                      className="alma-auth-input"
                    />
                    {errors.phone ? <p className="alma-auth-field-error">{errors.phone}</p> : null}
                  </label>

                  <label className="alma-auth-field" htmlFor="input-password-login">
                    <span>{text.password}</span>
                    <div style={{ position: "relative" }}>
                      <input
                        id="input-password-login"
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          clearFieldError("password", true);
                        }}
                        placeholder={text.passwordPlaceholder}
                        className="alma-auth-input"
                        style={{ paddingRight: "40px" }}
                      />
                      <button
                        type="button"
                        className="password-toggle"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label="Toggle password visibility"
                      >
                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                    {errors.password ? <p className="alma-auth-field-error">{errors.password}</p> : null}
                  </label>

                  <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "-8px", marginBottom: "8px" }}>
                    <button type="button" onClick={() => switchAuthMode("reset")} style={{ background: "none", border: "none", fontSize: "0.85rem", color: "var(--brand)", cursor: "pointer" }}>
                      忘记密码？
                    </button>
                  </div>
                </>
              )}

              {authMode === "register" ? (
                <label className="alma-auth-legal-agreement" htmlFor="input-legalAgreement">
                  <input
                    id="input-legalAgreement"
                    type="checkbox"
                    checked={agreedToLegal}
                    onChange={(e) => {
                      setAgreedToLegal(e.target.checked);
                      clearFieldError("form");
                    }}
                  />
                  <span>
                    {text.legalAgreementPrefix}
                    <Link href="/legal/terms" target="_blank" rel="noopener noreferrer">
                      {text.termsOfService}
                    </Link>
                    {text.legalAgreementConnector}
                    <Link href="/legal/privacy" target="_blank" rel="noopener noreferrer">
                      {text.privacyPolicy}
                    </Link>
                    {text.legalAgreementSuffix}
                  </span>
                </label>
              ) : null}

              {success ? <p className="alma-auth-success" style={{ color: "var(--brand)" }}>密码重置成功，请重新登录</p> : null}
              {errors.form ? <p className="alma-auth-error">{errors.form}</p> : null}

              <div className="alma-auth-footer-buttons">
                {authMode === "login" ? (
                  <>
                    <button type="submit" disabled={loading} className="alma-auth-submit alma-auth-main-btn">
                      {loading ? text.signingIn : text.signIn}
                    </button>
                    <button type="button" onClick={() => switchAuthMode("register")} className="alma-auth-register-btn">
                      {text.registerNow}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="submit" disabled={loading} className="alma-auth-submit alma-auth-main-btn">
                      {authMode === "reset" ? (loading ? "重置中..." : "重置密码") : (loading ? text.creatingAccount : text.createAccount)}
                    </button>
                    <button type="button" onClick={() => switchAuthMode("login")} className="alma-auth-register-btn">
                      {text.signInNow}
                    </button>
                  </>
                )}
              </div>
            </form>
          </div>
        </section>
      </section>
    </main>
  );
}
