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

  @Post("auth/send-code")
  sendCode(@Body() body: { phone?: string; scene?: "login" | "register" }) {
    return this.authService.sendCode(body);
  }

  @Post("auth/verify-code")
  verifyCode(
    @Body() body: { phone?: string; code?: string; displayName?: string; password?: string },
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    return this.authService.verifyCode(body, reply);
  }

  @Post("auth/register")
  register(@Body() body: { displayName?: string; phone?: string; password?: string }) {
    return this.authService.register(body);
  }

  @Post("auth/login")
  login(
    @Body() body: { identifier?: string; phone?: string; username?: string; password?: string },
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    return this.authService.login(body, reply);
  }

  @Post("auth/logout")
  logout(@Res({ passthrough: true }) reply: FastifyReply) {
    return this.authService.logout(reply);
  }

  @Post("auth/check-phone")
  checkPhoneExists(@Body() body: { phone?: string }) {
    return this.authService.checkPhoneExists(body.phone!);
  }

  @Post("auth/reset-password")
  resetPassword(@Body() body: { phone?: string; code?: string; newPassword?: string }) {
    return this.authService.resetPassword(body);
  }
}
