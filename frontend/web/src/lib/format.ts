export function formatNumber(value: number | string | undefined) {
  return new Intl.NumberFormat("en-US").format(Number(value || 0));
}

export function formatCost(value: number | string | undefined) {
  return `$${Number(value || 0).toFixed(4)}`;
}

export function formatPercent(value: number | string | undefined, fractionDigits = 1) {
  return `${Number(value || 0).toFixed(fractionDigits)}%`;
}

export function clampRatio(value: number | undefined) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, Number(value)));
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}`;
}

export function truncateText(value: string | undefined, length = 120) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length <= length) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, length - 3))}...`;
}

export function preprocessMarkdownMath(text: string): string {
  if (!text) return "";
  
  // 1. Replace LaTeX math commands with unicode equivalents
  let processed = text
    .replace(/\\rightarrow/g, "→")
    .replace(/\\leftarrow/g, "←")
    .replace(/\\Rightarrow/g, "⇒")
    .replace(/\\Leftarrow/g, "⇐")
    .replace(/\\leftrightarrow/g, "↔")
    .replace(/\\Leftrightarrow/g, "⇔")
    .replace(/\\alpha/g, "α")
    .replace(/\\beta/g, "β")
    .replace(/\\gamma/g, "γ")
    .replace(/\\delta/g, "δ")
    .replace(/\\theta/g, "θ")
    .replace(/\\pi/g, "π")
    .replace(/\\sigma/g, "σ")
    .replace(/\\lambda/g, "λ")
    .replace(/\\omega/g, "ω")
    .replace(/\\infty/g, "∞")
    .replace(/\\times/g, "×")
    .replace(/\\div/g, "÷")
    .replace(/\\pm/g, "±")
    .replace(/\\ge/g, "≥")
    .replace(/\\le/g, "≤")
    .replace(/\\neq/g, "≠")
    .replace(/\\approx/g, "≈");

  // 2. Remove inline math wrappers ($...$) around processed symbols
  processed = processed.replace(/\$\s*([^\$\n]*?[→←⇒⇐↔⇔α-ωΑ-Ω∞×÷±≥≤≠≈][^\$\n]*?)\s*\$/g, "$1");
  
  // Handle simple single-character or variable equations like "$x$" or "$A$"
  processed = processed.replace(/\$\s*([a-zA-Z0-9_+\-*\/=<>\s]+)\s*\$/g, (match, content) => {
    const trimmed = content.trim();
    if (trimmed.length === 1 || /[+\-*\/=<>]/.test(trimmed)) {
      return trimmed;
    }
    return match;
  });

  return processed;
}

