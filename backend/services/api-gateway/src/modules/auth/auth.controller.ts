import type { FastifyReply, FastifyRequest } from "fastify";
import { Body, Controller, Get, Post, Req, Res } from "@nestjs/common";

import { AuthService } from "./auth.service";

@Controller("api")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get("session")
  getSession(@Req() request: FastifyRequest) {
    return this.authService.getSession(request);
  }

  @Post("auth/register")
  register(@Body() body: { displayName?: string; identifier?: string; password?: string }) {
    return this.authService.register(body);
  }

  @Post("auth/login")
  login(
    @Body() body: { identifier?: string; password?: string },
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    return this.authService.login(body, reply);
  }

  @Post("auth/logout")
  logout(@Res({ passthrough: true }) reply: FastifyReply) {
    return this.authService.logout(reply);
  }
}
