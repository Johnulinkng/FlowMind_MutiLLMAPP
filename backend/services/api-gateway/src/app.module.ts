import { Module } from "@nestjs/common";

import { AgentController } from "./modules/agent/agent.controller";
import { AgentClientService } from "./modules/agent/agent.service";
import { AuthController } from "./modules/auth/auth.controller";
import { AuthService } from "./modules/auth/auth.service";
import { CatalogController } from "./modules/catalog/catalog.controller";
import { ChatController } from "./modules/chat/chat.controller";
import { LegalStreamController } from "./modules/chat/legal-stream.controller";
import { GatewayService } from "./modules/chat/gateway.service";
import { DashboardController } from "./modules/dashboard/dashboard.controller";
import { HealthController } from "./modules/health/health.controller";
import { StoreService } from "./modules/storage/store.service";
import { CasesController } from "./modules/cases/cases.controller";
import { CasesService } from "./modules/cases/cases.service";
import { MemoryService } from "./modules/cases/memory.service";
import { DocumentsService } from "./modules/cases/documents.service";

@Module({
  controllers: [
    CatalogController,
    HealthController,
    AgentController,
    AuthController,
    DashboardController,
    ChatController,
    LegalStreamController,
    CasesController
  ],
  providers: [
    StoreService,
    AuthService,
    AgentClientService,
    GatewayService,
    CasesService,
    MemoryService,
    DocumentsService
  ]
})
export class AppModule { }
