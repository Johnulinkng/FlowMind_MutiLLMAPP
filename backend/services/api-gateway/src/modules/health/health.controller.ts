import type { HealthSnapshot, ServiceHealth } from "@flowmind/contracts";
import { Controller, Get } from "@nestjs/common";

import { env } from "../../common/env";
import { AgentClientService } from "../agent/agent.service";
import { GatewayService } from "../chat/gateway.service";

@Controller("api")
export class HealthController {
  constructor(
    private readonly agentClient: AgentClientService,
    private readonly gatewayService: GatewayService
  ) {}

  @Get("health")
  async getHealth(): Promise<HealthSnapshot> {
    const services: ServiceHealth[] = [
      {
        name: "api-gateway",
        state: "healthy",
        detail: "Public HTTP boundary is reachable."
      }
    ];

    const agentCapabilities = await this.agentClient.getCapabilities();
    services.push({
      name: "agent-orchestrator",
      state: agentCapabilities[0]?.id === "fallback-decomposition" ? "degraded" : "healthy",
      detail:
        agentCapabilities[0]?.id === "fallback-decomposition"
          ? "TCP microservice is not reachable, gateway fallback is active."
          : "Private TCP microservice is responding."
    });

    const gatewayHealth = await this.gatewayService.checkGatewayHealth();
    services.push({
      name: "litellm-gateway",
      state: !env.LITELLM_PROXY_BASE_URL || !env.LITELLM_MASTER_KEY
        ? "unknown"
        : gatewayHealth.ok
          ? "healthy"
          : gatewayHealth.status === 502
            ? "offline"
            : "degraded",
      detail: gatewayHealth.detail || gatewayHealth.error || "LiteLLM gateway is responding."
    });

    return {
      ok: services.every((service) => service.state === "healthy"),
      checkedAt: new Date().toISOString(),
      services,
      modelStatuses: gatewayHealth.modelStatuses
    };
  }
}
