"use client";

import { useState, useRef, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { login, register } from "@/lib/browser-api";

export function LoginScreen() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (mode === "login") {
        await login({ identifier, password });
      } else {
        await register({ displayName, identifier, password });
      }
      startTransition(() => router.replace("/workbench"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求失败，请重试。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-shell">
      {/* Left brand panel */}
      <div className="auth-left">
        <div className="auth-left-content">
          <div className="auth-brand">
            <div className="logo-mark">FM</div>
            <span className="logo-text">FlowMind</span>
          </div>

          <h1>
            AI驱动的<br />
            <span>新一代法律智能</span>
          </h1>

          <p>
            专业的法律AI工作台，支持多模型智能调度、百万级中国法律卷宗库与裁判文书网实时检索，及全自动化多代理协作起草。
          </p>

          <div className="auth-features">
            {[
              "SuperVisor 全自动智能调度「检索特工」与「起草特工」协作",
              "毫秒级实时检索 43 万裁判文书与 5.5 万法条底层库",
              "一键生成符合法院/知产局标准的法律文书与OA答复",
              "Agent 思考推理链路全透明——每一次检索与调用实时可视",
            ].map(f => (
              <div key={f} className="auth-feature">
                <div className="auth-feature-dot" />
                <span>{f}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right auth panel */}
      <div className="auth-right">
        <form className="auth-form-card" onSubmit={handleSubmit}>
          <div>
            <p className="auth-form-title">{mode === "login" ? "平台登录" : "创建账号"}</p>
            <p className="auth-form-sub">
              {mode === "login" ? "进入您的专属法律智能工作台" : "立即注册并开启您的法律 AI 效率体系"}
            </p>
          </div>

          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab${mode === "login" ? " active" : ""}`}
              onClick={() => { setMode("login"); setError(""); }}
            >
              登录
            </button>
            <button
              type="button"
              className={`auth-tab${mode === "register" ? " active" : ""}`}
              onClick={() => { setMode("register"); setError(""); }}
            >
              注册
            </button>
          </div>

          {mode === "register" && (
            <div className="form-field">
              <label className="form-label" htmlFor="displayName">真实姓名</label>
              <input
                id="displayName"
                className="form-input"
                type="text"
                placeholder="例如：张伟"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                required
                autoComplete="name"
              />
            </div>
          )}

          <div className="form-field">
            <label className="form-label" htmlFor="identifier">企业邮箱 / 用户名</label>
            <input
              id="identifier"
              className="form-input"
              type="text"
              placeholder="lawyer@firm.com"
              value={identifier}
              onChange={e => setIdentifier(e.target.value)}
              required
              autoComplete="username"
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="password">密码</label>
            <input
              id="password"
              className="form-input"
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </div>

          {error && <div className="form-error">{error}</div>}

          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? "处理中..." : mode === "login" ? "登录系统" : "免费注册"}
          </button>

          <p style={{ fontSize: "0.75rem", color: "var(--ink-faint)", textAlign: "center" }}>
            继续操作即代表您同意《FlowMind 法律 AI 平台服务条款》及隐私协议。
          </p>
        </form>
      </div>
    </div>
  );
}
