import { Controller } from "@nestjs/common";
import { MessagePattern, Payload } from "@nestjs/microservices";
import { Observable } from "rxjs";

import { AgentRuntimeService } from "./agent.service";
import { runLegalStream } from "./legal/stream/legal-stream";
import { createBus, destroyBus } from "./legal/stream/agent-bus";
import type { PromptContext } from "./legal/prompts";
import { processDocumentExtraction, processMemoryAnalysis } from "./legal/tasks/information-extraction";
import { classifyLegalIntent } from "./legal/planning/intent-classifier";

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
    return new Observable((subscriber) => {
      const { threadId, userQuery, promptContext } = payload;
      
      const bus = createBus(threadId);
      
      bus.on("event", (event) => {
        subscriber.next(event);
        if (event.type === "done" || (event.type === "agent_status" && event.data.status === "error")) {
          if (event.type === "done") {
             setTimeout(() => subscriber.complete(), 50);
          }
        }
      });
      
      runLegalStream(threadId, userQuery, promptContext).catch(err => {
         subscriber.error(err);
      });

      return () => {
         bus.removeAllListeners();
         destroyBus(threadId);
      };
    });
  }

  @MessagePattern("agent.document.extract")
  async extractDocument(@Payload() payload: { type: string; text: string }) {
    return processDocumentExtraction(payload.type, payload.text);
  }

  @MessagePattern("agent.memory.analyze")
  async analyzeMemory(@Payload() payload: { lawyerId: string; conversation: string; existingPrefs: string }) {
    return processMemoryAnalysis(payload.lawyerId, payload.conversation, payload.existingPrefs);
  }

  @MessagePattern("agent.legal.intent")
  async classifyIntent(@Payload() payload: { query: string }) {
    return classifyLegalIntent(String(payload?.query || ""));
  }
}
