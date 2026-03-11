import { Body, Controller, Get, Post } from "@nestjs/common";

import { AgentClientService } from "./agent.service";

@Controller("api/agent")
export class AgentController {
  constructor(private readonly agentClient: AgentClientService) {}

  @Get("capabilities")
  async getCapabilities() {
    return {
      capabilities: await this.agentClient.getCapabilities()
    };
  }

  @Post("plan")
  async createPlan(@Body("goal") goal?: string) {
    const targetGoal = String(goal || "Scale the FlowMind platform").trim();
    return this.agentClient.createPlan(targetGoal);
  }
}
