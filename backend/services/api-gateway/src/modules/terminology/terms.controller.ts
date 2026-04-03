import { Controller, Get, Post, Delete, Param, Body, Req, Query } from "@nestjs/common";
import { TermsService } from "./terms.service";
import { AuthService } from "../auth/auth.service";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

const AddTermSchema = z.object({
  zh: z.string().min(1),
  en: z.string().min(1),
  domain: z.string().optional(),
  source: z.string().optional()
});

const ImportExcelSchema = z.object({
  base64Content: z.string().min(1)
});

@Controller("api/v1/terminology")
export class TermsController {
  constructor(
      private readonly termsService: TermsService,
      private readonly authService: AuthService
  ) {}

  @Get()
  async getTerms(@Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      // user.orgId enforces Tenant Isolation for fetching terminology
      return { terms: await this.termsService.listTerms(user.orgId) };
  }

  @Post()
  async createTerm(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = AddTermSchema.parse(rawBody);

      return this.termsService.addTerm(user.orgId, parsed);
  }

  @Post("import")
  async importTerms(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = ImportExcelSchema.parse(rawBody);

      return this.termsService.importDictionary(user.orgId, parsed.base64Content);
  }

  @Delete(":id")
  async deleteTerm(@Param("id") id: string, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      return this.termsService.deleteTerm(user.orgId, id);
  }

  // INTERNAL endpoint for agent-orchestrator to fetch terminology without user auth
  @Get("internal")
  async getTermsInternal(@Query("orgId") orgId: string) {
      if (!orgId) return { terms: [] };
      return { terms: await this.termsService.listTerms(orgId) };
  }
}
