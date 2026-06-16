"use client";

import { useEffect, useId, useMemo, useState } from "react";
import type { ReactNode } from "react";

type CodeProps = {
  className?: string;
  children?: ReactNode;
};

function codeText(children: ReactNode): string {
  return String(children ?? "").replace(/\n$/, "");
}

export function MermaidDiagram({ chart }: { chart: string }) {
  const reactId = useId();
  const diagramId = useMemo(
    () => `flowmind-mermaid-${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`,
    [reactId],
  );
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function render() {
      const source = chart.trim();
      if (!source) {
        setSvg("");
        setError("");
        return;
      }

      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: "base",
          themeVariables: {
            fontFamily: "Inter, system-ui, sans-serif",
            primaryColor: "#f8fafc",
            primaryBorderColor: "#94a3b8",
            primaryTextColor: "#0f172a",
            lineColor: "#64748b",
            secondaryColor: "#eef2ff",
            tertiaryColor: "#fefce8",
          },
        });
        await mermaid.parse(source, { suppressErrors: false });
        const result = await mermaid.render(diagramId, source);
        if (!cancelled) {
          setSvg(result.svg);
          setError("");
        }
      } catch (err: any) {
        if (!cancelled) {
          setSvg("");
          setError(err?.message || "Mermaid render failed");
        }
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [chart, diagramId]);

  if (svg) {
    return (
      <div
        className="mermaid-rendered"
        style={{
          margin: "10px 0",
          padding: "12px",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg-base)",
          overflowX: "auto",
        }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }

  return (
    <pre
      className={error ? "mermaid-fallback error" : "mermaid-fallback"}
      title={error || undefined}
      style={{
        background: "var(--bg-elevated)",
        color: "var(--ink)",
        border: "1px solid var(--border)",
        padding: "12px 16px",
        borderRadius: 8,
        overflowX: "auto",
        fontFamily: "monospace",
        fontSize: "0.85rem",
        lineHeight: 1.5,
        margin: "8px 0",
        width: "100%",
      }}
    >
      <code>{chart}</code>
    </pre>
  );
}

export function MarkdownCodeBlock({ className, children, ...props }: CodeProps) {
  const match = /language-(\w+)/.exec(className || "");
  const language = match?.[1]?.toLowerCase();
  const text = codeText(children);

  if (language === "mermaid") {
    return <MermaidDiagram chart={text} />;
  }

  return match ? (
    <pre
      className="markdown-code-block"
      style={{
        background: "var(--bg-elevated)",
        color: "var(--ink)",
        border: "1px solid var(--border)",
        padding: "12px 16px",
        borderRadius: 8,
        overflowX: "auto",
        fontFamily: "monospace",
        fontSize: "0.85rem",
        lineHeight: 1.5,
        margin: "8px 0",
        width: "100%",
      }}
    >
      <code className={className} {...props}>
        {children}
      </code>
    </pre>
  ) : (
    <code
      className={className}
      {...props}
      style={{
        background: "var(--bg-elevated)",
        color: "var(--brand)",
        border: "1px solid var(--border)",
        padding: "2px 4px",
        borderRadius: 4,
        fontFamily: "monospace",
      }}
    >
      {children}
    </code>
  );
}
