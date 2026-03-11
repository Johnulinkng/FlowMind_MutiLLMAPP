"use client";

import { startTransition, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { AppMeta } from "@/lib/contracts";

import { getAppMeta, getSession, login, register } from "@/lib/browser-api";
import { ShellHeader } from "@/components/shell-header";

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
        title="Sign in to the FlowMind platform."
        subtitle="The frontend stays thin, the API gateway owns auth, and LiteLLM stays behind service boundaries."
      />

      <section className="auth-layout">
        <article className="panel auth-panel">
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
              {busy ? "Working..." : mode === "login" ? "Sign in" : "Create account"}
            </button>
          </form>
        </article>

        <article className="panel info-panel">
          <p className="eyebrow">Runtime Notes</p>
          <h2>What changed</h2>
          <ul className="plain-list">
            <li>Auth is now handled by the `api-gateway` service, not the legacy UI server.</li>
            <li>Next.js only talks to the backend through same-origin proxy routes.</li>
            <li>Agent execution and LiteLLM access stay behind backend service boundaries.</li>
          </ul>
        </article>
      </section>
    </main>
  );
}
