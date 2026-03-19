"use client";

import { startTransition, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { AppMeta } from "@/lib/contracts";

import { getAppMeta, getSession, login, register } from "@/lib/browser-api";
import { LaneBoard } from "@/components/lane-board";
import { ShellHeader } from "@/components/shell-header";
import { StatusPill } from "@/components/status-pill";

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
        subtitle="A browser shell for operators, a gateway for policy and auth, and a private model router that stays outside the frontend."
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
              <p className="eyebrow">System map</p>
              <h2>What each layer owns</h2>
            </div>
          </div>

          <LaneBoard
            items={[
              {
                id: "edge",
                eyebrow: "Public edge",
                title: meta?.frontendApp || "frontend/web",
                owner: "Pages, session-aware navigation, same-origin proxy",
                detail: "This layer renders screens and forwards browser calls. It does not know provider keys or upstream model names.",
                sourceLabel: "Deploy switch",
                sourceDetail: "Set FLOWMIND_API_BASE_URL on the frontend deployment.",
                tone: "accent",
                statusLabel: meta?.deploymentTarget || "frontend"
              },
              {
                id: "gateway",
                eyebrow: "HTTP boundary",
                title: meta?.backendApp || "api-gateway",
                owner: "Auth, sessions, dashboards, health, chat dispatch",
                detail: "The gateway exposes the public API and translates stable model IDs into routed LiteLLM calls.",
                sourceLabel: "Source of truth",
                sourceDetail: "backend/services/api-gateway",
                tone: "neutral",
                statusLabel: "boundary"
              },
              {
                id: "agent",
                eyebrow: "Private runtime",
                title: "agent-orchestrator",
                owner: "Workflow planning and future tool execution",
                detail: "Agent logic stays behind the gateway so frontend and public clients do not couple to internal runtime behavior.",
                sourceLabel: "Service lane",
                sourceDetail: "backend/services/agent-orchestrator",
                tone: "neutral",
                statusLabel: "internal"
              },
              {
                id: "router",
                eyebrow: "AI router",
                title: "LiteLLM",
                owner: "Provider routing, retries, credentials, upstream aliases",
                detail: "Stable public model IDs map to provider models here, not in the browser and not in agent code.",
                sourceLabel: "Routing config",
                sourceDetail: "gateways/litellm/flowmind_proxy.yaml",
                tone: meta?.proxyBaseUrlConfigured ? "healthy" : "unknown",
                statusLabel: meta?.proxyBaseUrlConfigured ? "configured" : "pending"
              }
            ]}
          />

          <div className="runbook-grid">
            <article className="ops-note">
              <strong>Access mode</strong>
              <p>{meta?.allowRegistration ? "This environment allows self-service registration." : "Registration is currently restricted."}</p>
            </article>
            <article className="ops-note">
              <strong>Storage lane</strong>
              <p>{meta?.storageMode || "unknown"} stays behind the backend boundary and never ships in the browser bundle.</p>
            </article>
            <article className="ops-note">
              <strong>Model switch rule</strong>
              <p>Change public IDs in `model-catalog.ts`, change provider routing in `flowmind_proxy.yaml`, and keep frontend pages provider-agnostic.</p>
            </article>
            <article className="ops-note">
              <strong>Release reminder</strong>
              <p>After a model swap, smoke-test `/api/health`, `/api/models`, text chat, search, and image input before release.</p>
            </article>
          </div>

          <ul className="plain-list signal-list">
            <li>The frontend does not hold provider keys or direct LiteLLM credentials.</li>
            <li>Authentication is session-based and terminates at the API gateway.</li>
            <li>If deployed frontend requests return 503 on `/api/meta`, check `FLOWMIND_API_BASE_URL` first.</li>
          </ul>
        </article>
      </section>
    </main>
  );
}
