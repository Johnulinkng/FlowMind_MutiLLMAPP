"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
    const router = useRouter();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    async function handleSubmit(e: FormEvent) {
        e.preventDefault();
        setError("");
        setLoading(true);
        try {
            const res = await fetch("/api/v1/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({ email, password }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.message || "登录失败，请检查邮箱和密码");
            }
            router.push("/workbench");
        } catch (err: any) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }

    return (
        <div style={{
            minHeight: "100dvh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--bg-base)",
            padding: "24px",
        }}>
            <div style={{
                width: "100%",
                maxWidth: 400,
                background: "var(--bg-panel)",
                border: "1px solid var(--border)",
                borderRadius: "var(--r-xl)",
                padding: "40px 36px",
                boxShadow: "var(--shadow-lg)",
            }}>
                {/* Logo */}
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 32 }}>
                    <div style={{
                        width: 36, height: 36, borderRadius: "var(--r-sm)",
                        background: "linear-gradient(135deg, var(--brand) 0%, #a86a42 100%)",
                        display: "flex", alignItems: "center", justifyContent: "center",
                        fontWeight: 800, fontSize: "0.85rem", color: "white",
                    }}>FM</div>
                    <span style={{ fontWeight: 700, fontSize: "1.1rem", color: "var(--ink)" }}>FlowMind Legal AI</span>
                </div>

                <h1 style={{ fontSize: "1.3rem", fontWeight: 700, color: "var(--ink)", marginBottom: 8 }}>登录</h1>
                <p style={{ fontSize: "0.85rem", color: "var(--ink-muted)", marginBottom: 28 }}>欢迎回来，请输入您的账号信息</p>

                <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <label style={{ fontSize: "0.82rem", color: "var(--ink-muted)", fontWeight: 500 }}>邮箱</label>
                        <input
                            type="email"
                            required
                            value={email}
                            onChange={e => setEmail(e.target.value)}
                            placeholder="your@email.com"
                            style={{
                                padding: "10px 14px",
                                borderRadius: "var(--r-sm)",
                                border: "1px solid var(--border)",
                                background: "var(--bg-input)",
                                color: "var(--ink)",
                                fontSize: "0.9rem",
                                outline: "none",
                                transition: "border-color 0.15s",
                            }}
                        />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <label style={{ fontSize: "0.82rem", color: "var(--ink-muted)", fontWeight: 500 }}>密码</label>
                        <input
                            type="password"
                            required
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder="••••••••"
                            style={{
                                padding: "10px 14px",
                                borderRadius: "var(--r-sm)",
                                border: "1px solid var(--border)",
                                background: "var(--bg-input)",
                                color: "var(--ink)",
                                fontSize: "0.9rem",
                                outline: "none",
                                transition: "border-color 0.15s",
                            }}
                        />
                    </div>

                    {error && (
                        <p style={{ fontSize: "0.82rem", color: "var(--red)", background: "var(--red-soft)", padding: "10px 14px", borderRadius: "var(--r-sm)" }}>
                            {error}
                        </p>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        style={{
                            marginTop: 8,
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
                        {loading ? "登录中..." : "登录"}
                    </button>
                </form>

                <p style={{ marginTop: 24, fontSize: "0.78rem", color: "var(--ink-faint)", textAlign: "center" }}>
                    FlowMind Legal AI Platform — 企业版
                </p>
            </div>
        </div>
    );
}
