import type { AgentCapability, AgentPlan, AgentPlanStep } from "@flowmind/contracts";
import { Injectable } from "@nestjs/common";

@Injectable()
export class AgentRuntimeService {
  getCapabilities(): AgentCapability[] {
    return [
      {
        id: "workflow-decomposition",
        label: "Workflow Decomposition",
        outcome: "Break product work into service-specific steps."
      },
      {
        id: "release-sequencing",
        label: "Release Sequencing",
        outcome: "Map features into a safe rollout order for frontend, gateway, and agent layers."
      },
      {
        id: "agent-runtime-planning",
        label: "Agent Runtime Planning",
        outcome: "Prepare the platform for tool execution, memory, and orchestration."
      }
    ];
  }

  createPlan(goal: string): AgentPlan {
    const normalizedGoal = goal.trim() || "Scale the FlowMind agent platform";
    const steps = this.buildSteps(normalizedGoal);

    return {
      goal: normalizedGoal,
      summary:
        "Keep the browser focused on operator experience, route every public request through the gateway, and scale agent execution behind private service boundaries.",
      steps
    };
  }

  private buildSteps(goal: string): AgentPlanStep[] {
    const lowerGoal = goal.toLowerCase();
    const includeObservability = lowerGoal.includes("monitor") || lowerGoal.includes("observe");

    const steps: AgentPlanStep[] = [
      {
        id: "frontend-shell",
        title: "Stabilize the Next.js product shell",
        owner: "frontend",
        detail: "Keep navigation, operator dashboards, and workspace composition in the frontend service."
      },
      {
        id: "gateway-contracts",
        title: "Consolidate public HTTP contracts",
        owner: "gateway",
        detail: "Expose auth, model catalog, health, and workflow APIs through the API gateway only."
      },
      {
        id: "shared-dtos",
        title: "Share DTOs across services",
        owner: "shared",
        detail: "Use one contracts package so new agent flows do not drift between frontend and backend."
      },
      {
        id: "agent-runtime",
        title: "Move orchestration into the private agent runtime",
        owner: "agent",
        detail: "Handle planning, memory, tool access, and long-running workflows behind internal transport."
      }
    ];

    if (includeObservability) {
      steps.push({
        id: "observability",
        title: "Add distributed observability",
        owner: "shared",
        detail: "Trace each request across frontend, gateway, agent runtime, and LiteLLM dependencies."
      });
    }

    return steps;
  }
}
