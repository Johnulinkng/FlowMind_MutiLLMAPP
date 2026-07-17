"use client";

import { useSyncExternalStore } from "react";

export type TerminologyLanguage = "zh" | "en" | "ja" | "ko";
export type TerminologyTerm = {
  id?: string;
  _id?: string;
  zh?: string;
  en?: string;
  ja?: string;
  ko?: string;
  terms?: Partial<Record<TerminologyLanguage, string>>;
  domain?: string;
  source?: string;
  sourceLanguage?: TerminologyLanguage;
  targetLanguage?: TerminologyLanguage;
  projectId?: string;
  patentFamilyId?: string;
  confidence?: number;
  confirmationLevel?: "unreviewed" | "suggested" | "confirmed" | "rejected";
  version?: number;
  status?: "active" | "quarantined";
  isPreferred?: boolean;
  conflictGroupId?: string;
};

type TerminologySnapshot = {
  status: "idle" | "loading" | "ready" | "error";
  terms: TerminologyTerm[];
};

let snapshot: TerminologySnapshot = { status: "idle", terms: [] };
let loadingPromise: Promise<TerminologyTerm[]> | null = null;
const listeners = new Set<() => void>();

function publish(next: TerminologySnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function preloadTerminology(force = false): Promise<TerminologyTerm[]> {
  if (!force && snapshot.status === "ready") return Promise.resolve(snapshot.terms);
  if (!force && loadingPromise) return loadingPromise;

  publish({ ...snapshot, status: snapshot.status === "ready" ? "ready" : "loading" });
  loadingPromise = fetch("/api/v1/terminology", { credentials: "include" })
    .then(async response => {
      if (!response.ok) throw new Error(`Terminology request failed: ${response.status}`);
      const payload = await response.json() as { terms?: TerminologyTerm[] };
      const terms = Array.isArray(payload.terms) ? payload.terms : [];
      publish({ status: "ready", terms });
      return terms;
    })
    .catch(error => {
      publish({ ...snapshot, status: "error" });
      throw error;
    })
    .finally(() => {
      loadingPromise = null;
    });
  return loadingPromise;
}

export function updateTerminologyTerms(
  updater: TerminologyTerm[] | ((terms: TerminologyTerm[]) => TerminologyTerm[]),
) {
  const terms = typeof updater === "function" ? updater(snapshot.terms) : updater;
  publish({ status: "ready", terms });
}

export function useTerminologyStore() {
  const current = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  return {
    ...current,
    refresh: () => preloadTerminology(true),
  };
}
