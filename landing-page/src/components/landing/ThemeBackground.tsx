"use client";

import { useEffect, useState } from "react";

// ── 全程深色，只在同色温的暖炭色之间做极微呼吸 ──
// 不再有明暗切换，背景最大差值约 5% lightness
// 视觉分区靠内容卡片的 surface elevation，不靠背景翻转
type Theme = "base" | "deep" | "mid";

const THEME_COLORS: Record<Theme, string> = {
  base: "#100e0b",  // 暖炭基础：Hero / Demo / CTA / Footer
  deep: "#0c0a08",  // 更深：与 base 几乎一致，仅在 Demo 区制造轻微深度感
  mid:  "#161210",  // 轻微浅一档：架构区让内容呼吸，但绝不跳白
};

// 每个主题注入的 CSS 变量（ink / surface 系统不变）
const THEME_VARS: Record<Theme, Record<string, string>> = {
  base: {
    "--ink":         "#f0ede8",
    "--ink-soft":    "#b8b4ae",
    "--ink-muted":   "#6e6b66",
    "--ink-faint":   "#3a3836",
    "--surface":     "#1a1713",
    "--surface-2":   "#211e1a",
    "--surface-3":   "#2a2721",
    "--line":        "rgba(240,237,232,0.07)",
    "--line-mid":    "rgba(240,237,232,0.11)",
    "--line-strong": "rgba(240,237,232,0.20)",
    "--shadow":      "0 24px 64px rgba(0,0,0,0.55)",
  },
  deep: {
    "--ink":         "#f0ede8",
    "--ink-soft":    "#b8b4ae",
    "--ink-muted":   "#6e6b66",
    "--ink-faint":   "#3a3836",
    "--surface":     "#161310",
    "--surface-2":   "#1c1915",
    "--surface-3":   "#221f1b",
    "--line":        "rgba(240,237,232,0.06)",
    "--line-mid":    "rgba(240,237,232,0.10)",
    "--line-strong": "rgba(240,237,232,0.18)",
    "--shadow":      "0 24px 64px rgba(0,0,0,0.65)",
  },
  mid: {
    "--ink":         "#ede8e2",
    "--ink-soft":    "#b0aca6",
    "--ink-muted":   "#6a6660",
    "--ink-faint":   "#383430",
    "--surface":     "#201d1a",
    "--surface-2":   "#272421",
    "--surface-3":   "#2f2c28",
    "--line":        "rgba(240,237,232,0.08)",
    "--line-mid":    "rgba(240,237,232,0.13)",
    "--line-strong": "rgba(240,237,232,0.22)",
    "--shadow":      "0 24px 64px rgba(0,0,0,0.45)",
  },
};

// data-theme 映射：所有 section 都回到深色系
const SECTION_MAP: Record<string, Theme> = {
  dark:  "base",
  light: "mid",   // 理念、信任 → 轻微浅一档（不再翻白）
  gray:  "mid",   // 架构区   → 同上
};

export function ThemeBackground() {
  const [theme, setTheme] = useState<Theme>("base");

  useEffect(() => {
    const sections = document.querySelectorAll<HTMLElement>("[data-theme]");
    if (!sections.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        let best: IntersectionObserverEntry | null = null;
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            (!best || entry.intersectionRatio > best.intersectionRatio)
          ) {
            best = entry;
          }
        }
        if (best) {
          const raw = (best.target as HTMLElement).dataset.theme ?? "dark";
          const t: Theme = SECTION_MAP[raw] ?? "base";
          setTheme(t);
        }
      },
      { threshold: [0.2, 0.4, 0.6] }
    );

    sections.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const vars = THEME_VARS[theme];
    const root = document.documentElement;
    Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v));
  }, [theme]);

  return (
    <div
      aria-hidden="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: -10,
        backgroundColor: THEME_COLORS[theme],
        // 1.4s 柔和缓出：背景差异极小，视觉上完全感知不到"闪"
        transition: "background-color 1400ms cubic-bezier(0.4, 0, 0.2, 1)",
        pointerEvents: "none",
      }}
    />
  );
}
