"use client";

import React, { useState, type FormEvent } from "react";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import { Globe } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useI18n } from "@/components/providers/i18n-provider";

import { Eye, EyeOff } from "lucide-react";

type AuthMode = "login" | "register" | "reset";
type LoginMethod = "code" | "password";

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

export default function LoginPage() {
  const router = useRouter();
  const { messages } = useI18n();
  const text = messages.auth;

  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("code");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToLegal, setAgreedToLegal] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [codeSending, setCodeSending] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const heroLines = [text.heroLine1, text.heroLine2].filter(Boolean);
  const valueNotes = [text.note1, text.note3, text.note2];

  async function handleSendCode() {
    if (!phone) {
      setError("请输入手机号");
      return;
    }

    // 验证手机号格式
    const phoneRegex = /^1[3-9]\d{9}$/;
    if (!phoneRegex.test(phone)) {
      setError("请输入11位数字");
      return;
    }

    // 检查手机号是否已注册（仅注册场景需要检查，reset和login场景由后端判断）
    if (authMode === "register") {
      try {
        const checkRes = await fetch("/api/auth/check-phone", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ phone }),
        });

        const checkData = await checkRes.json().catch(() => ({}));
        
        if (checkData.ok && checkData.exists) {
          setError("该用户已存在，请登录");
          setTimeout(() => {
            setAuthMode("login");
          }, 1000);
          return;
        }
      } catch (err: unknown) {
        setError("检查手机号失败");
        return;
      }
    }

    setError("");
    setCodeSending(true);

    try {
      const res = await fetch("/api/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone, scene: authMode }),
      });

      const data = await res.json().catch(() => ({}));
      
      if (!res.ok || !data.ok) {
        if (data.needRegister || data.message === "用户不存在，请先注册" || (authMode === "reset" && data.message === "该手机号未注册")) {
          // 显示提示词
          const errorMessage = data.message || "用户不存在，请先注册";
          setError(errorMessage);
          
          if (authMode !== "reset") {
              // 2秒后跳转到注册页面
              setTimeout(() => {
                setAuthMode("register");
              }, 2000);
          }
        } else {
          setError(data.message || "发送失败");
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
      setError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setCodeSending(false);
    }
  }

  async function handleCodeAuth(e: FormEvent) {
    e.preventDefault();
    setError("");

    if (authMode === "reset") {
      return handlePasswordReset(e);
    }
    
    // 验证手机号
    if (!phone) {
      setError("请输入手机号");
      return;
    }

    // 验证手机号格式
    const phoneRegex = /^1[3-9]\d{9}$/;
    if (!phoneRegex.test(phone)) {
      setError("请输入11位数字");
      return;
    }

    // 验证验证码
    if (!code) {
      setError("请输入验证码");
      return;
    }
    
    // 注册时验证法律协议
    if (authMode === "register" && !agreedToLegal) {
      setError("请阅读并同意用户协议和隐私政策");
      return;
    }
    
    // 注册时验证密码长度（如果输入了密码）
    if (authMode === "register" && password && password.length < 4) {
      setError("密码至少4个字符");
      return;
    }
    
    setLoading(true);

    try {
      const res = await fetch("/api/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          phone,
          code,
          displayName: authMode === "register" ? username : undefined,
          password: authMode === "register" ? password : undefined,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || (authMode === "login" ? "登录失败" : "注册失败"));
      }

      // 登录/注册成功，直接跳转到主页
      setTimeout(() => {
        setLoading(false);
        window.location.href = "/workbench";
      }, 1000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : text.fallbackError);
      setLoading(false);
    }
  }

  async function handlePasswordReset(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    if (!phone) { setError("请输入手机号"); setLoading(false); return; }
    if (!code) { setError("请输入验证码"); setLoading(false); return; }
    if (!password || password.length < 4) { setError("新密码至少4个字符"); setLoading(false); return; }

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone, code, newPassword: password }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || "密码重置失败");
      }

      setError("");
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setAuthMode("login");
        setLoginMethod("password");
        setLoading(false);
      }, 1500);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "重置失败");
      setLoading(false);
    }
  }

  async function handlePasswordLogin(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const body: Record<string, string> = { password };
      if (username) body.username = username;
      if (phone) body.phone = phone;

      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.needRegister) {
          setAuthMode("register");
          setError(data.message || "请先注册");
          setLoading(false);
          return;
        }
        throw new Error(data.message || "登录失败");
      }

      // 处理200 OK但是 needRegister 的情况
      const jsonData = await res.json().catch(() => ({}));
      if (jsonData.needRegister) {
        setAuthMode("register");
        setError(jsonData.message || "请先注册");
        setLoading(false);
        return;
      }

      // 登录成功，直接跳转到主页
      setTimeout(() => {
        setLoading(false);
        window.location.href = "/workbench";
      }, 1000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : text.fallbackError);
      setLoading(false);
    }
  }

  function switchAuthMode(mode: AuthMode) {
    setAuthMode(mode);
    // 清空错误提示
    setError("");
    setCode("");
    setUsername("");
    // 保留手机号
    // setPhone("");
    setPassword("");
    setLoginMethod("code");
    // 切换到注册模式时重置法律协议同意状态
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
              <span className="alma-auth-brand-mark">FM</span>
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

            {/* 登录方式切换（仅登录模式显示） */}
            {authMode === "login" && (
              <div className="alma-auth-tabs" role="tablist" aria-label="Login method">
                <button
                  id="tab-code"
                  type="button"
                  className={`alma-auth-tab ${loginMethod === "code" ? "active" : ""}`}
                  onClick={() => setLoginMethod("code")}
                >
                  {text.codeLoginTab}
                </button>
                <button
                  id="tab-password"
                  type="button"
                  className={`alma-auth-tab ${loginMethod === "password" ? "active" : ""}`}
                  onClick={() => setLoginMethod("password")}
                >
                  {text.passwordLoginTab}
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="alma-auth-form">
              {/* 验证码登录/注册/重置表单 */}
              {(authMode === "register" || authMode === "reset" || loginMethod === "code") && (
                <>
                  <label className="alma-auth-field" htmlFor="input-phone">
                    <span>{text.phoneLabel}</span>
                    <div className="alma-auth-phone-row">
                      <input
                        id="input-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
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
                  </label>

                  <label className="alma-auth-field" htmlFor="input-code">
                    <span>{text.codeLabel}</span>
                    <input
                        id="input-code"
                        type="text"
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
                        placeholder={text.codePlaceholder}
                        className="alma-auth-input"
                      />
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
                            onChange={(e) => setPassword(e.target.value)}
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
                      </label>
                    </>
                  )}
                </>
              )}

              {/* 密码登录表单 */}
              {authMode === "login" && loginMethod === "password" && (
                <>
                  <label className="alma-auth-field" htmlFor="input-phone-pwd">
                    <span>{text.phoneLabel}</span>
                    <input
                      id="input-phone-pwd"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder={text.phonePlaceholder}
                      className="alma-auth-input"
                    />
                  </label>

                  <label className="alma-auth-field" htmlFor="input-password-login">
                    <span>{text.password}</span>
                    <div style={{ position: "relative" }}>
                      <input
                          id="input-password-login"
                          type={showPassword ? "text" : "password"}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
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
                    onChange={(e) => setAgreedToLegal(e.target.checked)}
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

              {success ? <p className="alma-auth-success" style={{color: "var(--brand)"}}>密码重置成功，请重新登录</p> : null}
              {error ? <p className="alma-auth-error">{error}</p> : null}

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
