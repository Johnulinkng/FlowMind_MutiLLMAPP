import { Module } from "@nestjs/common";

import { AgentRuntimeController } from "./agent.controller";
import { AgentRuntimeService } from "./agent.service";
import { RagInternalController } from "./rag.controller";

@Module({
  controllers: [AgentRuntimeController, RagInternalController],
  providers: [AgentRuntimeService]
})
export class AppModule {}
