"use client";

import React, { useState, type FormEvent } from "react";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import { useRouter } from "next/navigation";

import { useI18n } from "@/components/providers/i18n-provider";

type AuthMode = "login" | "register";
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
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [codeSending, setCodeSending] = useState(false);
  const [countdown, setCountdown] = useState(0);

  async function handleSendCode() {
    if (!phone) {
      setError("请输入手机号");
      return;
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

      // 调试信息
      console.log('API Response:', data);
      console.log('res.ok:', res.ok);
      console.log('data.ok:', data.ok);
      console.log('Need Register:', data.needRegister);
      console.log('Message:', data.message);
      
      if (!res.ok || !data.ok) {
        if (data.needRegister || data.message === "用户不存在，请先注册") {
          // 显示提示词
          const errorMessage = data.message || "用户不存在，请先注册";
          setError(errorMessage);
          console.log('Showing error message:', errorMessage);
          
          // 2秒后跳转到注册页面
          setTimeout(() => {
            console.log('Redirecting to register page after 2 seconds...');
            setAuthMode("register");
          }, 2000);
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
    
    // 注册时先验证密码长度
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

      // 登录/注册成功，1秒后恢复按钮状态
      setTimeout(() => {
        setLoading(false);
        // window.location.href = "/workbench";
      }, 1000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : text.fallbackError);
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

      // 登录成功，1秒后恢复按钮状态
      setTimeout(() => {
        setLoading(false);
        // window.location.href = "/workbench";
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
              {text.heroLine1}
              <br />
              {text.heroLine2}
            </h1>
            <p className="alma-auth-copy">{text.storyCopy}</p>

            <div className="alma-auth-notes">
              <div className="alma-auth-note">
                <span className="alma-auth-note-index">01</span>
                <p>{text.note1}</p>
              </div>
              <div className="alma-auth-note">
                <span className="alma-auth-note-index">02</span>
                <p>{text.note2}</p>
              </div>
            </div>
          </div>
        </aside>

        <section className="alma-auth-panel-wrap">
          <div className="alma-auth-panel">
            <div className="alma-auth-panel-head">
              <p className="alma-auth-kicker">
                {authMode === "login" ? text.loginKicker : text.registerKicker}
              </p>
              <h2 className="alma-auth-kicker-p">
                {authMode === "login" ? text.loginTitle : text.registerTitle}
              </h2>
              <p className="alma-auth-subcopy">
                {authMode === "login" ? text.loginSubcopy : text.registerSubcopy}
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
              {/* 验证码登录/注册表单 */}
              {(authMode === "register" || loginMethod === "code") && (
                <>
                  <label className="alma-auth-field" htmlFor="input-phone">
                    <span>{text.phoneLabel}</span>
                    <div className="alma-auth-phone-row">
                      <input
                        id="input-phone"
                        type="tel"
                        required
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
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      placeholder={text.codePlaceholder}
                      className="alma-auth-input"
                    />
                  </label>

                  {authMode === "register" && (
                    <>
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

                      <label className="alma-auth-field" htmlFor="input-password">
                        <span>{text.passwordOptional} (至少4位)</span>
                        <input
                          id="input-password"
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={text.passwordPlaceholder}
                          className="alma-auth-input"
                        />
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
                    <input
                      id="input-password-login"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={text.passwordPlaceholder}
                      className="alma-auth-input"
                    />
                  </label>
                </>
              )}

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
                    {loading ? text.creatingAccount : text.createAccount}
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
