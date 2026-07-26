import type { AgentCapability, AgentPlan } from "@flowmind/contracts";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ClientProxy, ClientProxyFactory, Transport } from "@nestjs/microservices";
import { firstValueFrom, timeout } from "rxjs";

import { env } from "../../common/env";

const DEFAULT_DOCUMENT_VISION_FALLBACK_TIMEOUT_MS = 60_000;

export function resolveDocumentVisionFallbackTimeoutMs(rawValue?: string): number {
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) && parsed >= 5_000
    ? Math.min(Math.floor(parsed), 120_000)
    : DEFAULT_DOCUMENT_VISION_FALLBACK_TIMEOUT_MS;
}

export interface LegalIntentClassification {
  intent: string;
  isTranslation: boolean;
  confidence: number;
  targetLanguage?: string | null;
  sourceScope?: "attached_files" | "inline_text" | "none";
}

export interface SessionTitleGenerationResult {
  title: string;
}

export interface TerminologyEditExtractionRequest {
  sourceParagraph: string;
  originalTarget: string;
  revisedTarget: string;
  sourceLanguage?: "zh" | "en" | "ja" | "ko";
  targetLanguage?: "zh" | "en" | "ja" | "ko";
  edits?: { before: string; after: string }[];
}

export interface SourceTerminologyExtractionRequest {
  sourceText: string;
  sourceLanguage?: "zh" | "en" | "ja" | "ko";
  targetLanguage?: "zh" | "en" | "ja" | "ko";
  existingTerminology?: Array<{
    terms?: { zh?: string; en?: string; ja?: string; ko?: string };
    zh?: string;
    en?: string;
    ja?: string;
    ko?: string;
  }>;
  maxTerms?: number;
}

@Injectable()
export class AgentClientService implements OnModuleDestroy {
  private readonly client: ClientProxy = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: {
      host: env.AGENT_SERVICE_HOST,
      port: env.AGENT_SERVICE_PORT
    }
  });

  async getCapabilities(): Promise<AgentCapability[]> {
    try {
      return await firstValueFrom(
        this.client.send<AgentCapability[]>("agent.capabilities", {}).pipe(timeout(2000))
      );
    } catch {
      return [
        {
          id: "fallback-decomposition",
          label: "Fallback Planning",
          outcome: "Agent service is not reachable yet, using gateway-side fallback planning."
        }
      ];
    }
  }

  async createPlan(goal: string): Promise<AgentPlan> {
    try {
      return await firstValueFrom(
        this.client.send<AgentPlan>("agent.plan", { goal }).pipe(timeout(2000))
      );
    } catch {
      return {
        goal,
        summary: "The agent orchestrator is offline, but the gateway can still suggest a rollout skeleton.",
        steps: [
          {
            id: "gateway-contracts",
            title: "Freeze API contracts",
            owner: "shared",
            detail: "Define stable DTOs before frontend and agent services drift apart."
          },
          {
            id: "frontend-shell",
            title: "Keep the Next.js app thin",
            owner: "frontend",
            detail: "Use the frontend as the operator console and keep execution logic behind the API gateway."
          },
          {
            id: "agent-runtime",
            title: "Recover private agent runtime",
            owner: "agent",
            detail: "Restore the orchestrator service and move tool calling plus workflow state there."
          }
        ]
      };
    }
  }

  async searchVectorDb(q: string, collection: string): Promise<any> {
    try {
      return await firstValueFrom(
        this.client.send("rag.search", { q, collection }).pipe(timeout(12000))
      );
    } catch (err: any) {
      return { error: err.message || "RAG Search timeout" };
    }
  }

  async getVectorDbHealth(): Promise<any> {
    try {
      return await firstValueFrom(
        this.client.send("rag.health", {}).pipe(timeout(6000))
      );
    } catch (err: any) {
      throw new Error(err.message || "RAG Health timeout");
    }
  }

  streamLegalRequest(threadId: string, userQuery: string, promptContext: any, bus: any): { promise: Promise<void>, unsubscribe: () => void } {
    let sub: any = null;
    let settle: (() => void) | null = null;
    let settled = false;
    const promise = new Promise<void>((resolve, reject) => {
      settle = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      console.log(`[AgentClient] Sending agent.legal.stream for thread=${threadId}, query length=${userQuery?.length ?? 0}`);
      const obs = this.client.send("agent.legal.stream", { threadId, userQuery, promptContext });
      let eventCount = 0;
      
      sub = obs.subscribe({
        next: (event: any) => {
          eventCount++;
          if (eventCount <= 3 || event.type === "done" || event.type === "agent_status") {
            console.log(`[AgentClient] Event #${eventCount}: type=${event.type}`);
          }
          bus.emit("event", event);
        },
        error: (err: any) => {
          if (settled) return;
          settled = true;
          console.error(`[AgentClient] TCP stream error for thread=${threadId}:`, err.message || err);
          bus.emit_status("system", "error", err.message || "TCP stream error");
          bus.emit_done();
          reject(err);
        },
        complete: () => {
          console.log(`[AgentClient] TCP stream complete for thread=${threadId}, total events=${eventCount}`);
          if (eventCount === 0) {
            console.warn(`[AgentClient] WARNING: Observable completed with ZERO events — orchestrator may not be processing.`);
          }
          settle?.();
        }
      });
    });
    return {
      promise,
      unsubscribe: () => {
        void firstValueFrom(
          this.client.send("agent.legal.cancel", {
            threadId,
            executionId: promptContext?.workflowExecutionId,
          }).pipe(timeout(5000))
        ).catch(() => undefined);
        if (sub) sub.unsubscribe();
        settle?.();
      }
    };
  }

  async extractDocumentIntelligence(payload: {
    filename: string;
    text: string;
    sourceScope: "catalog" | "full";
  }): Promise<any> {
    try {
      return await firstValueFrom(
        this.client.send("agent.document.extract", payload).pipe(timeout(300000))
      );
    } catch (err: any) {
      console.error("[AgentClientService] Document extraction failed:", err);
      throw err;
    }
  }

  async getDocumentOcrPrompt(): Promise<string> {
    const response = await firstValueFrom(
      this.client.send<{ prompt: string }>("agent.document.ocr_prompt", {}).pipe(timeout(5000))
    );
    const prompt = String(response?.prompt || "").trim();
    if (!prompt) throw new Error("Document OCR prompt is unavailable");
    return prompt;
  }

  async getDocumentLayoutOcrPrompt(): Promise<string> {
    const response = await firstValueFrom(
      this.client.send<{ prompt: string }>("agent.document.layout_ocr_prompt", {}).pipe(timeout(5000))
    );
    const prompt = String(response?.prompt || "").trim();
    if (!prompt) throw new Error("Document layout OCR prompt is unavailable");
    return prompt;
  }

  async extractDocumentVisionText(payload: {
    filename: string;
    mimeType: string;
    imageBase64: string;
    pageNumber: number;
    totalPages: number;
  }): Promise<{ text: string }> {
    const timeoutMs = resolveDocumentVisionFallbackTimeoutMs(process.env.DOCUMENT_VISION_FALLBACK_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
      return await firstValueFrom(
        this.client.send<{ text: string }>("agent.document.vision_ocr", payload).pipe(timeout(timeoutMs))
      );
    } catch (err: any) {
      console.error(
        `[AgentClientService] Vision OCR fallback failed filename=${payload.filename} `
        + `timeoutMs=${timeoutMs} elapsedMs=${Date.now() - startedAt} error=${err?.message || err}`
      );
      throw err;
    }
  }

  async extractUserPreferences(lawyerId: string, conversation: string, existingPrefs: string): Promise<string> {
    try {
      return await firstValueFrom(
        this.client.send("agent.memory.analyze", { lawyerId, conversation, existingPrefs }).pipe(timeout(120000))
      );
    } catch (err: any) {
      console.error("[AgentClientService] Memory analysis failed:", err);
      return "";
    }
  }

  async classifyLegalIntent(query: string): Promise<LegalIntentClassification> {
    try {
      return await firstValueFrom(
        this.client.send<LegalIntentClassification>("agent.legal.intent", { query }).pipe(timeout(120000))
      );
    } catch (err: any) {
      const payload = err?.error;
      const message =
        (typeof payload === "object" && payload?.message) ||
        err?.message ||
        "Intent classification failed";
      const code =
        (typeof payload === "object" && payload?.code) ||
        err?.code ||
        "INTENT_CLASSIFICATION_FAILED";
      const normalized = new Error(message) as Error & { code?: string };
      normalized.code = String(code);
      throw normalized;
    }
  }

  async generateSessionTitle(query: string): Promise<SessionTitleGenerationResult> {
    try {
      return await firstValueFrom(
        this.client.send<SessionTitleGenerationResult>("agent.session.title", { query }).pipe(timeout(120000))
      );
    } catch (err: any) {
      const payload = err?.error;
      const message =
        (typeof payload === "object" && payload?.message) ||
        err?.message ||
        "Session title generation failed";
      const code =
        (typeof payload === "object" && payload?.code) ||
        err?.code ||
        "SESSION_TITLE_GENERATION_FAILED";
      const normalized = new Error(message) as Error & { code?: string };
      normalized.code = String(code);
      throw normalized;
    }
  }

  async extractTerminologyFromEdit(payload: TerminologyEditExtractionRequest): Promise<any> {
    try {
      return await firstValueFrom(
        this.client.send("agent.terminology.extract_edit", payload).pipe(timeout(30000))
      );
    } catch (err: any) {
      console.error("[AgentClientService] Terminology edit extraction failed:", err?.message || err);
      return { terms: [] };
    }
  }

  async extractTerminologyFromSource(payload: SourceTerminologyExtractionRequest): Promise<any> {
    try {
      return await firstValueFrom(
        this.client.send("agent.terminology.extract_source", payload).pipe(timeout(180000))
      );
    } catch (err: any) {
      console.error("[AgentClientService] Source terminology extraction failed:", err?.message || err);
      const normalized = new Error(err?.message || "Source terminology extraction failed") as Error & { code?: string };
      normalized.code = String(err?.code || err?.error?.code || "TERMINOLOGY_PREFLIGHT_FAILED");
      throw normalized;
    }
  }

  async selectDocumentArchiveCase(payload: {
    document: Record<string, unknown>;
    cases: Array<Record<string, unknown>>;
  }): Promise<{ action?: "link" | "unfiled"; caseId?: string | null; reason?: string } | null> {
    try {
      return await firstValueFrom(
        this.client.send("agent.document.auto_archive", payload).pipe(timeout(120000))
      );
    } catch (err: any) {
      console.error("[AgentClientService] Automatic document filing failed:", err?.message || err);
      throw err;
    }
  }

  async onModuleDestroy() {
    await this.client.close();
  }
}
