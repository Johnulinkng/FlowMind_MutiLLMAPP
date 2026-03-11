import "dotenv/config";
import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { MicroserviceOptions, Transport } from "@nestjs/microservices";

import { AppModule } from "./app.module";

async function bootstrap() {
  const host = process.env.AGENT_SERVICE_HOST || "0.0.0.0";
  const port = Number(process.env.AGENT_SERVICE_PORT || 4501);

  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.TCP,
    options: {
      host,
      port
    }
  });

  await app.listen();
}

bootstrap();
