"use client";

import type { ServiceState } from "@/lib/contracts";

type StatusTone = ServiceState | "accent" | "neutral";

type StatusPillProps = {
  label: string;
  tone?: StatusTone;
};

export function StatusPill({ label, tone = "neutral" }: StatusPillProps) {
  return <span className={`pill ${tone}`}>{label}</span>;
}
