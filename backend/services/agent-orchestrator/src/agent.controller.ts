import { Controller } from "@nestjs/common";
import { MessagePattern, Payload } from "@nestjs/microservices";

import { AgentRuntimeService } from "./agent.service";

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
}
