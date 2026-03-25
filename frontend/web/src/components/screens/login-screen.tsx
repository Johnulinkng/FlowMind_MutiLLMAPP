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
      setError(err instanceof Error ? err.message : "Request failed. Please try again.");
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
            AI-powered<br />
            <span>legal intelligence</span>
          </h1>

          <p>
            A professional legal AI workspace with multi-model orchestration,
            RAG-indexed law databases, and real-time document drafting.
          </p>

          <div className="auth-features">
            {[
              "Supervisor orchestrates Researcher and Drafter agents automatically",
              "Searches 430,000+ legal precedents and 55,000+ statutes in real-time",
              "Generates court-ready legal documents with one request",
              "All reasoning is fully transparent — see every tool call as it happens",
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
            <p className="auth-form-title">{mode === "login" ? "Sign in" : "Create account"}</p>
            <p className="auth-form-sub">
              {mode === "login" ? "Access your legal workspace." : "Start your legal AI workspace today."}
            </p>
          </div>

          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab${mode === "login" ? " active" : ""}`}
              onClick={() => { setMode("login"); setError(""); }}
            >
              Sign in
            </button>
            <button
              type="button"
              className={`auth-tab${mode === "register" ? " active" : ""}`}
              onClick={() => { setMode("register"); setError(""); }}
            >
              Register
            </button>
          </div>

          {mode === "register" && (
            <div className="form-field">
              <label className="form-label" htmlFor="displayName">Full name</label>
              <input
                id="displayName"
                className="form-input"
                type="text"
                placeholder="e.g. Zhang Wei"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                required
                autoComplete="name"
              />
            </div>
          )}

          <div className="form-field">
            <label className="form-label" htmlFor="identifier">Email or username</label>
            <input
              id="identifier"
              className="form-input"
              type="text"
              placeholder="your@email.com"
              value={identifier}
              onChange={e => setIdentifier(e.target.value)}
              required
              autoComplete="username"
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="password">Password</label>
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
            {loading ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}
          </button>

          <p style={{ fontSize: "0.75rem", color: "var(--ink-faint)", textAlign: "center" }}>
            By continuing you agree to FlowMind Legal AI Terms of Service.
          </p>
        </form>
      </div>
    </div>
  );
}
