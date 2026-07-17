import { Module } from "@nestjs/common";

import { AgentController } from "./modules/agent/agent.controller";
import { AgentClientService } from "./modules/agent/agent.service";
import { AuthController } from "./modules/auth/auth.controller";
import { AuthService } from "./modules/auth/auth.service";
import { AliyunSmsService } from "./modules/auth/aliyun-sms.service";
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
import { DocumentProcessor } from "./modules/cases/document.processor";
import { ExportService } from "./modules/cases/export.service";
import { ArchiveImportService } from "./modules/cases/archive-import.service";
import { TermsController } from "./modules/terminology/terms.controller";
import { TermsService } from "./modules/terminology/terms.service";
import { KnowledgeController } from "./modules/knowledge/knowledge.controller";
import { WorkflowTaskService } from "./modules/tasks/workflow-task.service";

@Module({
  controllers: [
    CatalogController,
    HealthController,
    AgentController,
    AuthController,
    DashboardController,
    ChatController,
    LegalStreamController,
    CasesController,
    TermsController,
    KnowledgeController
  ],
  providers: [
    StoreService,
    AliyunSmsService,
    AuthService,
    AgentClientService,
    GatewayService,
    CasesService,
    MemoryService,
    DocumentsService,
    DocumentProcessor,
    ExportService,
    ArchiveImportService,
    TermsService,
    WorkflowTaskService
  ]
})
export class AppModule { }
