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
    new FastifyAdapter({ logger: true })
  );

  await app.register(cookie as any);

  app.enableCors({
    origin: corsOrigins,
    credentials: true
  });

  await app.listen({ host: "0.0.0.0", port: env.PORT });
}

bootstrap();
