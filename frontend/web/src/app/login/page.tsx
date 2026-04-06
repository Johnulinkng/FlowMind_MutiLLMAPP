"use client";

import React, { useState, type FormEvent } from "react";

type Mode = "login" | "register";

export default function LoginPage() {
    const [mode, setMode] = useState<Mode>("login");
    const [displayName, setDisplayName] = useState("");
    const [identifier, setIdentifier] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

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
                // Hard navigation so the browser commits the Set-Cookie before the next page loads
                window.location.href = "/workbench";
            } else {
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
                // Auto-login after register
                const loginRes = await fetch("/api/auth/login", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ identifier, password }),
                });
                if (loginRes.ok) {
                    // Hard navigation so the browser commits the Set-Cookie before the next page loads
                    window.location.href = "/workbench";
                } else {
                    setMode("login");
                    setError("Account created. Please log in.");
                }
            }
        } catch (err: any) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }

    const cardStyle: React.CSSProperties = {
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-base)",
        padding: "24px",
    };

    const panelStyle: React.CSSProperties = {
        width: "100%",
        maxWidth: 420,
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-xl)",
        padding: "40px 36px",
        boxShadow: "var(--shadow-lg)",
    };

    const inputStyle: React.CSSProperties = {
        padding: "10px 14px",
        borderRadius: "var(--r-sm)",
        border: "1px solid var(--border)",
        background: "var(--bg-input)",
        color: "var(--ink)",
        fontSize: "0.9rem",
        outline: "none",
        transition: "border-color 0.15s",
        width: "100%",
        boxSizing: "border-box",
    };

    const labelStyle: React.CSSProperties = {
        fontSize: "0.82rem",
        color: "var(--ink-muted)",
        fontWeight: 500,
        marginBottom: 4,
        display: "block",
    };

    return (
        <div style={cardStyle}>
            <div style={panelStyle}>
                {/* Logo */}
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 28 }}>
                    <div style={{
                        width: 36, height: 36, borderRadius: "var(--r-sm)",
                        background: "linear-gradient(135deg, var(--brand) 0%, #a86a42 100%)",
                        display: "flex", alignItems: "center", justifyContent: "center",
                        fontWeight: 800, fontSize: "0.85rem", color: "white",
                    }}>FM</div>
                    <span style={{ fontWeight: 700, fontSize: "1.1rem", color: "var(--ink)" }}>FlowMind Legal AI</span>
                </div>

                {/* Tab switcher */}
                <div style={{
                    display: "flex",
                    background: "var(--bg-elevated)",
                    borderRadius: "var(--r-sm)",
                    padding: "3px",
                    marginBottom: 28,
                    gap: 2,
                }}>
                    {(["login", "register"] as Mode[]).map(m => (
                        <button
                            key={m}
                            id={`tab-${m}`}
                            onClick={() => { setMode(m); setError(""); }}
                            style={{
                                flex: 1,
                                padding: "8px",
                                borderRadius: "calc(var(--r-sm) - 2px)",
                                border: "none",
                                background: mode === m ? "var(--bg-panel)" : "transparent",
                                color: mode === m ? "var(--ink)" : "var(--ink-muted)",
                                fontWeight: mode === m ? 600 : 400,
                                fontSize: "0.85rem",
                                cursor: "pointer",
                                transition: "all 0.15s",
                                boxShadow: mode === m ? "var(--shadow-sm)" : "none",
                                textTransform: "capitalize",
                            }}
                        >
                            {m === "login" ? "Sign In" : "Register"}
                        </button>
                    ))}
                </div>

                <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    {mode === "register" && (
                        <div style={{ display: "flex", flexDirection: "column" }}>
                            <label style={labelStyle} htmlFor="input-displayName">Display Name</label>
                            <input
                                id="input-displayName"
                                type="text"
                                required
                                value={displayName}
                                onChange={e => setDisplayName(e.target.value)}
                                placeholder="Your full name"
                                style={inputStyle}
                            />
                        </div>
                    )}

                    <div style={{ display: "flex", flexDirection: "column" }}>
                        <label style={labelStyle} htmlFor="input-identifier">Email / Phone</label>
                        <input
                            id="input-identifier"
                            type="text"
                            required
                            value={identifier}
                            onChange={e => setIdentifier(e.target.value)}
                            placeholder="your@email.com"
                            style={inputStyle}
                        />
                    </div>

                    <div style={{ display: "flex", flexDirection: "column" }}>
                        <label style={labelStyle} htmlFor="input-password">Password</label>
                        <input
                            id="input-password"
                            type="password"
                            required
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder="••••••••"
                            style={inputStyle}
                        />
                    </div>

                    {error && (
                        <p style={{
                            fontSize: "0.82rem",
                            color: "var(--red)",
                            background: "var(--red-soft)",
                            padding: "10px 14px",
                            borderRadius: "var(--r-sm)",
                            margin: 0,
                        }}>
                            {error}
                        </p>
                    )}

                    <button
                        id="btn-submit"
                        type="submit"
                        disabled={loading}
                        style={{
                            marginTop: 4,
                            padding: "12px",
                            borderRadius: "var(--r-sm)",
                            border: "none",
                            background: loading ? "var(--bg-elevated)" : "var(--brand)",
                            color: loading ? "var(--ink-faint)" : "white",
                            fontWeight: 600,
                            fontSize: "0.9rem",
                            cursor: loading ? "not-allowed" : "pointer",
                            transition: "background 0.15s",
                        }}
                    >
                        {loading
                            ? (mode === "login" ? "Signing in..." : "Creating account...")
                            : (mode === "login" ? "Sign In" : "Create Account")}
                    </button>
                </form>

                <p style={{ marginTop: 24, fontSize: "0.78rem", color: "var(--ink-faint)", textAlign: "center" }}>
                    FlowMind Legal AI Platform — Enterprise
                </p>
            </div>
        </div>
    );
}
