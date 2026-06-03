"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentClientService = void 0;
const common_1 = require("@nestjs/common");
const microservices_1 = require("@nestjs/microservices");
const rxjs_1 = require("rxjs");
const env_1 = require("../../common/env");
let AgentClientService = class AgentClientService {
    client = microservices_1.ClientProxyFactory.create({
        transport: microservices_1.Transport.TCP,
        options: {
            host: env_1.env.AGENT_SERVICE_HOST,
            port: env_1.env.AGENT_SERVICE_PORT
        }
    });
    async getCapabilities() {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.capabilities", {}).pipe((0, rxjs_1.timeout)(2000)));
        }
        catch {
            return [
                {
                    id: "fallback-decomposition",
                    label: "Fallback Planning",
                    outcome: "Agent service is not reachable yet, using gateway-side fallback planning."
                }
            ];
        }
    }
    async createPlan(goal) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.plan", { goal }).pipe((0, rxjs_1.timeout)(2000)));
        }
        catch {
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
    async searchVectorDb(q, collection) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("rag.search", { q, collection }).pipe((0, rxjs_1.timeout)(12000)));
        }
        catch (err) {
            return { error: err.message || "RAG Search timeout" };
        }
    }
    async getVectorDbHealth() {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("rag.health", {}).pipe((0, rxjs_1.timeout)(6000)));
        }
        catch (err) {
            throw new Error(err.message || "RAG Health timeout");
        }
    }
    streamLegalRequest(threadId, userQuery, promptContext, bus) {
        return new Promise((resolve, reject) => {
            console.log(`[AgentClient] Sending agent.legal.stream for thread=${threadId}, query length=${userQuery?.length ?? 0}`);
            const obs = this.client.send("agent.legal.stream", { threadId, userQuery, promptContext });
            let eventCount = 0;
            obs.subscribe({
                next: (event) => {
                    eventCount++;
                    if (eventCount <= 3 || event.type === "done" || event.type === "agent_status") {
                        console.log(`[AgentClient] Event #${eventCount}: type=${event.type}`);
                    }
                    bus.emit("event", event);
                },
                error: (err) => {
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
                    resolve();
                }
            });
        });
    }
    async extractDocumentIntelligence(type, text) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.document.extract", { type, text }).pipe((0, rxjs_1.timeout)(300000)));
        }
        catch (err) {
            console.error("[AgentClientService] Document extraction failed:", err);
            throw err;
        }
    }
    async extractUserPreferences(lawyerId, conversation, existingPrefs) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.memory.analyze", { lawyerId, conversation, existingPrefs }).pipe((0, rxjs_1.timeout)(120000)));
        }
        catch (err) {
            console.error("[AgentClientService] Memory analysis failed:", err);
            return "";
        }
    }
    async classifyLegalIntent(query) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.legal.intent", { query }).pipe((0, rxjs_1.timeout)(120000)));
        }
        catch (err) {
            const payload = err?.error;
            const message = (typeof payload === "object" && payload?.message) ||
                err?.message ||
                "Intent classification failed";
            const code = (typeof payload === "object" && payload?.code) ||
                err?.code ||
                "INTENT_CLASSIFICATION_FAILED";
            const normalized = new Error(message);
            normalized.code = String(code);
            throw normalized;
        }
    }
    async generateSessionTitle(query) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.session.title", { query }).pipe((0, rxjs_1.timeout)(120000)));
        }
        catch (err) {
            const payload = err?.error;
            const message = (typeof payload === "object" && payload?.message) ||
                err?.message ||
                "Session title generation failed";
            const code = (typeof payload === "object" && payload?.code) ||
                err?.code ||
                "SESSION_TITLE_GENERATION_FAILED";
            const normalized = new Error(message);
            normalized.code = String(code);
            throw normalized;
        }
    }
    async extractTerminologyFromEdit(payload) {
        try {
            return await (0, rxjs_1.firstValueFrom)(this.client.send("agent.terminology.extract_edit", payload).pipe((0, rxjs_1.timeout)(30000)));
        }
        catch (err) {
            console.error("[AgentClientService] Terminology edit extraction failed:", err?.message || err);
            return { terms: [] };
        }
    }
    async onModuleDestroy() {
        await this.client.close();
    }
};
exports.AgentClientService = AgentClientService;
exports.AgentClientService = AgentClientService = __decorate([
    (0, common_1.Injectable)()
], AgentClientService);
