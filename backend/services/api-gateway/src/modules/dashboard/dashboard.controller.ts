import { Controller, Get, NotFoundException, Param, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import { AuthService } from "../auth/auth.service";
import { publicModelCatalog } from "../catalog/model-catalog";
import { StoreService } from "../storage/store.service";
import {
  buildAdminDashboard,
  buildAdminFileList,
  buildAdminOverview,
  buildAdminUserList,
  buildUserDashboard,
  buildUserInspector
} from "./analytics";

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

  // ─── Enhanced overview with docs / cases / sessions / hourly distribution ──

  @Get("admin/overview")
  async getAdminOverview(@Req() request: FastifyRequest, @Query("days") days?: string) {
    await this.authService.requireAdmin(request);

    const daysNum = parsePositiveInteger(days, 30);

    const [users, logs, docCount, caseCount, sessionCount, recentDocs] = await Promise.all([
      this.store.listUsers(),
      this.store.listUsageLogs(),
      this.store.documents.countDocuments({}),
      this.store.cases.countDocuments({}),
      this.store.sessions.countDocuments({}),
      this.store.documents.find({}).sort({ uploadedAt: -1 }).limit(50).toArray()
    ]);

    return buildAdminOverview({
      users,
      logs,
      models: publicModelCatalog,
      days: daysNum,
      docCount,
      caseCount,
      sessionCount,
      recentDocs
    });
  }

  // ─── Admin user list (paginated + searchable) ───────────────────────────────

  @Get("admin/users-list")
  async getAdminUserList(
    @Req() request: FastifyRequest,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
    @Query("q") q?: string
  ) {
    await this.authService.requireAdmin(request);

    const [users, logs] = await Promise.all([this.store.listUsers(), this.store.listUsageLogs()]);

    return buildAdminUserList({
      users,
      logs,
      query: q,
      page: parsePositiveInteger(page, 1),
      limit: parsePositiveInteger(limit, 20)
    });
  }

  // ─── Admin file list (paginated) ────────────────────────────────────────────

  @Get("admin/files-list")
  async getAdminFileList(
    @Req() request: FastifyRequest,
    @Query("page") page?: string,
    @Query("limit") limit?: string
  ) {
    await this.authService.requireAdmin(request);

    const docs = await this.store.documents.find({}).sort({ uploadedAt: -1 }).toArray();

    return buildAdminFileList({
      docs,
      page: parsePositiveInteger(page, 1),
      limit: parsePositiveInteger(limit, 20)
    });
  }

  // ─── Single user inspector ──────────────────────────────────────────────────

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
