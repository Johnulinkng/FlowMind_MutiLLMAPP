import { Module } from "@nestjs/common";

import { AgentRuntimeController } from "./agent.controller";
import { AgentRuntimeService } from "./agent.service";

@Module({
  controllers: [AgentRuntimeController],
  providers: [AgentRuntimeService]
})
export class AppModule {}
