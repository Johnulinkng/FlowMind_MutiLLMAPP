import type { ChatRequest } from "@flowmind/contracts";
import { Body, Controller, Post, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import { AuthService } from "../auth/auth.service";
import { GatewayService } from "./gateway.service";

@Controller("api")
export class ChatController {
  constructor(
    private readonly authService: AuthService,
    private readonly gatewayService: GatewayService
  ) {}

  @Post("chat")
  async chat(@Req() request: FastifyRequest, @Body() body: ChatRequest) {
    const user = await this.authService.requireUser(request);

    return this.gatewayService.dispatchChat(
      {
        id: user.id,
        displayName: user.displayName
      },
      body
    );
  }
}
