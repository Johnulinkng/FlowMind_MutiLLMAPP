"use client";

/**
 * QuickAskPanel — single-turn direct LLM chat via POST /api/chat.
 * Uses GET /api/models to populate the model selector.
 * No agent orchestration — instant response for quick legal questions.
 */

import { useState, useEffect } from "react";
import { Send, Loader2, ChevronDown } from "lucide-react";

interface LlmModel {
  id: string;
  label: string;
  provider: string;
  supportsImage: boolean;
  supportsSearch: boolean;
}

interface ChatResponse {
  ok: boolean;
  text?: string;
  error?: string;
  durationMs: number;
  model?: string;
  provider?: string;
}

export default function QuickAskPanel() {
  const [models, setModels] = useState<LlmModel[]>([]);
  const [selectedModel, setSelectedModel] = useState("legal-supervisor");
  const [prompt, setPrompt] = useState("");
  const [useWebSearch, setUseWebSearch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ChatResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/models");
        if (res.ok) {
          const data = await res.json();
          const list: LlmModel[] = data.models ?? [];
          setModels(list);
          if (list.length > 0 && !list.find(m => m.id === selectedModel)) {
            setSelectedModel(list[0]!.id);
          }
        }
      } catch { /* non-blocking */ }
      finally { setModelsLoading(false); }
    })();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: selectedModel, prompt: prompt.trim(), useWebSearch }),
      });
      const data: ChatResponse = await res.json();
      setResult(data);
    } catch (err: any) {
      setResult({ ok: false, error: err.message ?? "Request failed", durationMs: 0 });
    } finally {
      setLoading(false);
    }
  }

  const currentModel = models.find(m => m.id === selectedModel);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "12px 0" }}>
      {/* Model selector */}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <label style={{ fontSize: "0.75rem", color: "var(--ink-muted)", flexShrink: 0 }}>Model</label>
        <div style={{ position: "relative", flex: 1 }}>
          <select
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
            disabled={modelsLoading}
            style={{
              width: "100%", padding: "4px 24px 4px 8px", fontSize: "0.78rem",
              background: "var(--bg-elevated)", border: "1px solid var(--border)",
              borderRadius: 6, color: "var(--ink)", appearance: "none", cursor: "pointer",
            }}
          >
            {modelsLoading
              ? <option>Loading models...</option>
              : models.map(m => <option key={m.id} value={m.id}>{m.label} ({m.provider})</option>)
            }
          </select>
          <ChevronDown size={12} style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", color: "var(--ink-muted)" }} />
        </div>
      </div>

      {/* Web search toggle */}
      {currentModel?.supportsSearch && (
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.75rem", color: "var(--ink-muted)", cursor: "pointer" }}>
          <input type="checkbox" checked={useWebSearch} onChange={e => setUseWebSearch(e.target.checked)} />
          Enable web search grounding
        </label>
      )}

      {/* Prompt form */}
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <textarea
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder="Ask a quick legal question..."
          rows={3}
          style={{
            width: "100%", padding: "8px 10px", fontSize: "0.82rem", resize: "vertical",
            background: "var(--bg-elevated)", border: "1px solid var(--border)",
            borderRadius: 6, color: "var(--ink)", fontFamily: "inherit",
          }}
        />
        <button
          type="submit"
          disabled={loading || !prompt.trim()}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            padding: "6px 14px", fontSize: "0.8rem", borderRadius: 6, cursor: "pointer",
            background: "var(--brand)", color: "#fff", border: "none",
            opacity: loading || !prompt.trim() ? 0.5 : 1,
          }}
        >
          {loading ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
          {loading ? "Asking..." : "Ask"}
        </button>
      </form>
      {/* Result */}
      {result && (
        <div style={{
          padding: "10px 12px", borderRadius: 6, fontSize: "0.8rem", lineHeight: 1.6,
          background: result.ok ? "var(--bg-elevated)" : "rgba(220,50,50,0.08)",
          border: `1px solid ${result.ok ? "var(--border)" : "rgba(220,50,50,0.3)"}`,
          color: result.ok ? "var(--ink)" : "var(--red, #dc3232)",
        }}>
          {result.ok
            ? <div style={{ whiteSpace: "pre-wrap" }}>{result.text}</div>
            : <div>Error: {result.error}</div>
          }
          {result.ok && result.durationMs > 0 && (
            <div style={{ marginTop: 6, fontSize: "0.72rem", color: "var(--ink-muted)" }}>
              {result.model} · {result.provider} · {result.durationMs}ms
            </div>
          )}
        </div>
      )}
    </div>
  );
}
