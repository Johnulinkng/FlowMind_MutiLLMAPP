import { Controller } from "@nestjs/common";
import { MessagePattern, Payload, RpcException } from "@nestjs/microservices";
import { Observable } from "rxjs";

import { AgentRuntimeService } from "./agent.service";
import { runLegalStream } from "./legal/stream/legal-stream";
import { createBus, destroyBus } from "./legal/stream/agent-bus";
import { buildDocumentLayoutOcrPrompt, buildDocumentOcrPrompt, type PromptContext } from "./legal/prompts";
import { processDocumentAutoArchive, processDocumentExtraction, processDocumentVisionOcr, processMemoryAnalysis } from "./legal/tasks/information-extraction";
import { extractTerminologyFromEdit, extractTerminologyFromSource } from "./legal/tasks/terminology-extraction";
import { classifyLegalIntent } from "./legal/planning/intent-classifier";
import { generateSessionTitle } from "./legal/planning/session-title-generator";
import { beginExecution, cancelExecution } from "./legal/stream/cancellation";

@Controller()
export class AgentRuntimeController {
  constructor(private readonly agentRuntimeService: AgentRuntimeService) {}

  @MessagePattern("agent.capabilities")
  getCapabilities() {
    return this.agentRuntimeService.getCapabilities();
  }

  @MessagePattern("agent.plan")
  getPlan(@Payload() payload: { goal?: string }) {
    return this.agentRuntimeService.createPlan(String(payload?.goal || ""));
  }

  @MessagePattern("agent.legal.stream")
  streamLegalRequest(@Payload() payload: { threadId: string; userQuery: string; promptContext?: PromptContext }) {
    console.log(`[AgentController] Received agent.legal.stream: thread=${payload?.threadId}, query length=${payload?.userQuery?.length ?? 0}`);
    return new Observable((subscriber) => {
      const { threadId, userQuery, promptContext } = payload;
      beginExecution(threadId, promptContext?.workflowExecutionId);
      
      const bus = createBus(threadId);
      let eventCount = 0;
      
      bus.on("event", (event) => {
        eventCount++;
        if (eventCount <= 3 || event.type === "done" || event.type === "agent_status") {
          console.log(`[AgentController] Bus event #${eventCount}: type=${event.type}`);
        }
        subscriber.next(event);
        if (event.type === "done" || (event.type === "agent_status" && event.data.status === "error")) {
          if (event.type === "done") {
             console.log(`[AgentController] Stream done for thread=${threadId}, total events=${eventCount}`);
             setTimeout(() => subscriber.complete(), 50);
          }
        }
      });
      
      console.log(`[AgentController] Starting runLegalStream for thread=${threadId}`);
      runLegalStream(threadId, userQuery, promptContext).then(() => {
         console.log(`[AgentController] runLegalStream resolved for thread=${threadId}`);
      }).catch(err => {
         console.error(`[AgentController] runLegalStream error for thread=${threadId}:`, err.message || err);
         subscriber.error(err);
      });

      return () => {
         console.log(`[AgentController] Teardown for thread=${threadId}, total events=${eventCount}`);
         cancelExecution(threadId, promptContext?.workflowExecutionId);
         bus.removeAllListeners();
         destroyBus(threadId);
      };
    });
  }

  @MessagePattern("agent.document.extract")
  async extractDocument(@Payload() payload: { filename?: string; text?: string; sourceScope?: "catalog" | "full" }) {
    return processDocumentExtraction(payload);
  }

  @MessagePattern("agent.document.ocr_prompt")
  getDocumentOcrPrompt() {
    return { prompt: buildDocumentOcrPrompt() };
  }

  @MessagePattern("agent.document.layout_ocr_prompt")
  getDocumentLayoutOcrPrompt() {
    return { prompt: buildDocumentLayoutOcrPrompt() };
  }

  @MessagePattern("agent.document.auto_archive")
  async autoArchiveDocument(@Payload() payload: { document?: Record<string, unknown>; cases?: Array<Record<string, unknown>> }) {
    return processDocumentAutoArchive(payload);
  }

  @MessagePattern("agent.legal.cancel")
  cancelLegalRequest(@Payload() payload: { threadId?: string; executionId?: string }) {
    const threadId = String(payload?.threadId || "").trim();
    return { cancelled: threadId ? cancelExecution(threadId, payload?.executionId) : false };
  }

  @MessagePattern("agent.document.vision_ocr")
  async extractDocumentVision(@Payload() payload: {
    filename?: string;
    mimeType?: string;
    imageBase64?: string;
    pageNumber?: number;
    totalPages?: number;
  }) {
    return processDocumentVisionOcr(payload);
  }

  @MessagePattern("agent.memory.analyze")
  async analyzeMemory(@Payload() payload: { lawyerId: string; conversation: string; existingPrefs: string }) {
    return processMemoryAnalysis(payload.lawyerId, payload.conversation, payload.existingPrefs);
  }

  @MessagePattern("agent.terminology.extract_edit")
  async extractTerminologyEdit(@Payload() payload: any) {
    return extractTerminologyFromEdit(payload);
  }

  @MessagePattern("agent.terminology.extract_source")
  async extractTerminologySource(@Payload() payload: any) {
    return extractTerminologyFromSource(payload);
  }

  @MessagePattern("agent.legal.intent")
  async classifyIntent(@Payload() payload: { query: string }) {
    try {
      return await classifyLegalIntent(String(payload?.query || ""));
    } catch (err: any) {
      const code = err?.detail?.code || "INTENT_CLASSIFICATION_FAILED";
      throw new RpcException({
        code,
        message: err?.message || "Intent classification failed"
      });
    }
  }

  @MessagePattern("agent.session.title")
  async createSessionTitle(@Payload() payload: { query: string }) {
    try {
      return await generateSessionTitle(String(payload?.query || ""));
    } catch (err: any) {
      const code = err?.detail?.code || "SESSION_TITLE_GENERATION_FAILED";
      throw new RpcException({
        code,
        message: err?.message || "Session title generation failed"
      });
    }
  }
}
