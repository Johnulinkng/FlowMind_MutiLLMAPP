"use client";

import React, { useState, type FormEvent } from "react";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import { Globe } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useI18n } from "@/components/providers/i18n-provider";
import type { Locale } from "@/i18n/locales";

type Mode = "login" | "register";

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
  const { locale, setLocale, messages } = useI18n();
  const text = messages.auth;

  const [mode, setMode] = useState<Mode>("login");
  const [displayName, setDisplayName] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [agreedToLegal, setAgreedToLegal] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const heroLines = [text.heroLine1, text.heroLine2].filter(Boolean);
  const valueNotes = [text.note1, text.note3, text.note2];

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (mode === "login") {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ identifier, password }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || "Login failed. Check your credentials.");
        }

        window.location.href = "/workbench";
        return;
      }

      if (!agreedToLegal) {
        throw new Error(text.legalAgreementRequired);
      }

      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ displayName, identifier, password }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || "Registration failed.");
      }

      const loginRes = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ identifier, password }),
      });

      if (loginRes.ok) {
        window.location.href = "/workbench";
      } else {
        setMode("login");
        setError(text.registerSuccess);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : text.fallbackError);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={`alma-auth-page ${authSerif.variable} ${authSans.variable}`}>
      <div className="alma-auth-backdrop" aria-hidden="true">
        <span className="alma-auth-orb alma-auth-orb-one" />
        <span className="alma-auth-orb alma-auth-orb-two" />
        <span className="alma-auth-grid" />
      </div>

      {/* <div className="alma-auth-toolbar">
        <label className="alma-auth-locale" aria-label={text.languageLabel}>
          <Globe size={14} strokeWidth={1.8} />
          <select
            className="alma-auth-locale-select"
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
          >
            <option value="zh-CN">中文</option>
            <option value="en">EN</option>
          </select>
        </label>
      </div> */}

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
              <p className="alma-auth-kicker">{mode === "login" ? text.loginKicker : text.registerKicker}</p>
              <h2 className="alma-auth-kicker-p">{mode === "login" ? text.loginTitle : text.registerTitle}</h2>
              <p className="alma-auth-subcopy">
                {mode === "login" ? text.loginSubcopy : text.registerSubcopy}
              </p>
            </div>

            <div className="alma-auth-tabs" role="tablist" aria-label="Authentication mode">
              {(["login", "register"] as Mode[]).map((value) => (
                <button
                  key={value}
                  id={`tab-${value}`}
                  type="button"
                  className={`alma-auth-tab ${mode === value ? "active" : ""}`}
                  onClick={() => {
                    setMode(value);
                    if (value === "register") {
                      setAgreedToLegal(false);
                    }
                    setError("");
                  }}
                >
                  {value === "login" ? text.loginTab : text.registerTab}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="alma-auth-form">
              {mode === "register" ? (
                <label className="alma-auth-field" htmlFor="input-displayName">
                  <span>{text.displayName}</span>
                  <input
                    id="input-displayName"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={text.displayNamePlaceholder}
                    className="alma-auth-input"
                  />
                </label>
              ) : null}

              <label className="alma-auth-field" htmlFor="input-identifier">
                <span>{text.identifier}</span>
                <input
                  id="input-identifier"
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={text.identifierPlaceholder}
                  className="alma-auth-input"
                />
              </label>

              <label className="alma-auth-field" htmlFor="input-password">
                <span>{text.password}</span>
                <input
                  id="input-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={text.passwordPlaceholder}
                  className="alma-auth-input"
                />
              </label>

              {mode === "register" ? (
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

              {error ? <p className="alma-auth-error">{error}</p> : null}

              <button
                id="btn-submit"
                type="submit"
                disabled={loading || (mode === "register" && !agreedToLegal)}
                className="alma-auth-submit"
              >
                {loading
                  ? mode === "login"
                    ? text.signingIn
                    : text.creatingAccount
                  : mode === "login"
                    ? text.signIn
                    : text.createAccount}
              </button>
            </form>

            <p className="alma-auth-footer">{text.footer}</p>
          </div>
        </section>
      </section>
    </main>
  );
}
