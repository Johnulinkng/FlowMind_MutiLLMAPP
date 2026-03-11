import { Controller, Get, NotFoundException, Param, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import { AuthService } from "../auth/auth.service";
import { publicModelCatalog } from "../catalog/model-catalog";
import { StoreService } from "../storage/store.service";
import { buildAdminDashboard, buildUserDashboard, buildUserInspector } from "./analytics";

function parsePositiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

@Controller("api")
export class DashboardController {
  constructor(
    private readonly authService: AuthService,
    private readonly store: StoreService
  ) {}

  @Get("me/dashboard")
  async getMyDashboard(@Req() request: FastifyRequest, @Query("days") days?: string) {
    const user = await this.authService.requireUser(request);
    const logs = await this.store.listUsageLogs({ userId: user.id });

    return buildUserDashboard({
      user,
      logs,
      models: publicModelCatalog,
      days: parsePositiveInteger(days, 14)
    });
  }

  @Get("admin/dashboard")
  async getAdminDashboard(@Req() request: FastifyRequest, @Query("days") days?: string) {
    await this.authService.requireAdmin(request);

    const [users, logs] = await Promise.all([this.store.listUsers(), this.store.listUsageLogs()]);

    return buildAdminDashboard({
      users,
      logs,
      models: publicModelCatalog,
      days: parsePositiveInteger(days, 30)
    });
  }

  @Get("admin/users/:id")
  async getUserInspector(
    @Req() request: FastifyRequest,
    @Param("id") userId: string,
    @Query("days") days?: string
  ) {
    await this.authService.requireAdmin(request);

    const user = await this.store.findUserById(userId);
    if (!user) {
      throw new NotFoundException("User not found.");
    }

    const logs = await this.store.listUsageLogs({ userId: user.id });

    return buildUserInspector({
      user,
      logs,
      models: publicModelCatalog,
      days: parsePositiveInteger(days, 30)
    });
  }
}
