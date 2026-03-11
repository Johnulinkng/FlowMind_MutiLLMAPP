"use client";

import { startTransition, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { AppMeta } from "@/lib/contracts";

import { getAppMeta, getSession, login, register } from "@/lib/browser-api";
import { ShellHeader } from "@/components/shell-header";
import { StatusPill } from "@/components/status-pill";
import { TopologyStrip } from "@/components/topology-strip";

export function LoginScreen() {
  const router = useRouter();
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [displayName, setDisplayName] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const [nextMeta, session] = await Promise.all([getAppMeta(), getSession()]);
        if (!active) {
          return;
        }

        setMeta(nextMeta);
        if (!nextMeta.allowRegistration) {
          setMode("login");
        }

        if (session.user) {
          startTransition(() => {
            router.replace(session.user?.role === "admin" ? "/admin" : "/workbench");
          });
        }
      } catch (nextError) {
        if (!active) {
          return;
        }

        setError(nextError instanceof Error ? nextError.message : "Unable to load the platform.");
      }
    })();

    return () => {
      active = false;
    };
  }, [router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");

    try {
      if (mode === "login") {
        await login({ identifier, password });
      } else {
        await register({ displayName, identifier, password });
        await login({ identifier, password });
      }

      const nextSession = await getSession();
      startTransition(() => {
        router.replace(nextSession.user?.role === "admin" ? "/admin" : "/workbench");
      });
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell">
      <ShellHeader
        current="login"
        title="Sign in to FlowMind"
        subtitle="A thin Next.js edge, a TypeScript backend boundary, and a model router hidden behind service edges."
      />

      <section className="auth-layout">
        <article className="panel auth-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Access</p>
              <h2>{mode === "login" ? "Operator sign-in" : "Create an account"}</h2>
            </div>
            <StatusPill label={meta?.stage?.toUpperCase() || "STAGE"} tone="accent" />
          </div>

          <div className="auth-tabs">
            <button
              type="button"
              className={mode === "login" ? "tab-button active" : "tab-button"}
              onClick={() => setMode("login")}
            >
              Login
            </button>
            <button
              type="button"
              className={mode === "register" ? "tab-button active" : "tab-button"}
              onClick={() => setMode("register")}
              disabled={!meta?.allowRegistration}
            >
              Register
            </button>
          </div>

          <form className="auth-form" onSubmit={handleSubmit}>
            {mode === "register" ? (
              <label className="field">
                <span>Display name</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Your team-facing name"
                  required
                />
              </label>
            ) : null}

            <label className="field">
              <span>Email or phone</span>
              <input
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                placeholder="name@example.com or 13800138000"
                required
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 8 characters"
                required
              />
            </label>

            {error ? <p className="form-error">{error}</p> : null}

            <button type="submit" className="primary-button" disabled={busy}>
              {busy ? "Working..." : mode === "login" ? "Enter control plane" : "Create account"}
            </button>
          </form>
        </article>

        <article className="panel info-panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">System shape</p>
              <h2>What this frontend is responsible for</h2>
            </div>
          </div>

          <TopologyStrip
            compact
            items={[
              {
                id: "edge",
                eyebrow: "Public",
                title: meta?.frontendApp || "frontend/web",
                detail: "Handles page rendering and same-origin API proxying.",
                tone: "accent",
                statusLabel: meta?.deploymentTarget || "frontend"
              },
              {
                id: "gateway",
                eyebrow: "Backend",
                title: meta?.backendApp || "api-gateway",
                detail: "Owns auth, sessions, dashboards, and chat dispatch.",
                tone: "neutral",
                statusLabel: "boundary"
              },
              {
                id: "router",
                eyebrow: "AI router",
                title: "LiteLLM",
                detail: "Maps stable model IDs to provider-specific models and keys.",
                tone: meta?.proxyBaseUrlConfigured ? "healthy" : "unknown",
                statusLabel: meta?.proxyBaseUrlConfigured ? "configured" : "pending"
              }
            ]}
          />

          <div className="ops-note-grid">
            <article className="ops-note">
              <strong>Registration</strong>
              <p>{meta?.allowRegistration ? "This environment allows self-service registration." : "Registration is currently restricted."}</p>
            </article>
            <article className="ops-note">
              <strong>Storage</strong>
              <p>{meta?.storageMode || "unknown"} sits behind the backend boundary and never flows into the browser bundle.</p>
            </article>
          </div>

          <ul className="plain-list">
            <li>The frontend does not hold provider keys or direct LiteLLM credentials.</li>
            <li>Authentication is session-based and terminates at the API gateway.</li>
            <li>Model switching should happen in backend catalog and LiteLLM routing config, not in page code.</li>
          </ul>
        </article>
      </section>
    </main>
  );
}
