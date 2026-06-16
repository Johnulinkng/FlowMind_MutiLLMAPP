import "dotenv/config";
import "reflect-metadata";

import cookie from "@fastify/cookie";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";

import { AppModule } from "./app.module";
import { corsOrigins, env } from "./common/env";

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: true,
      bodyLimit: 52428800,
      requestTimeout: 1800000,
      connectionTimeout: 1800000,
      keepAliveTimeout: 1800000
    })
  );

  await app.register(cookie as any);

  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    exposedHeaders: ["x-session-id", "x-thread-id"]
  });

  await app.listen({ host: "0.0.0.0", port: env.PORT });
}

bootstrap();
