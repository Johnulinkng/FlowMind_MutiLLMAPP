import { Controller, Get, Post, Patch, Delete, Param, Body, Req, Query } from "@nestjs/common";
import { TermsService } from "./terms.service";
import { AuthService } from "../auth/auth.service";
import { AgentClientService } from "../agent/agent.service";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

const LanguageTermMapSchema = z.object({
  zh: z.string().optional(),
  en: z.string().optional(),
  ja: z.string().optional(),
  ko: z.string().optional()
}).optional();

const AddTermSchema = z.object({
  zh: z.string().optional(),
  en: z.string().optional(),
  ja: z.string().optional(),
  ko: z.string().optional(),
  terms: LanguageTermMapSchema,
  domain: z.string().optional(),
  source: z.string().optional(),
  sourceLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  targetLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  projectId: z.string().max(200).optional(),
  patentFamilyId: z.string().max(200).optional(),
  confidence: z.number().min(0).max(1).optional(),
  confirmationLevel: z.enum(["unreviewed", "suggested", "confirmed", "rejected"]).optional()
}).refine((value) => {
  const terms = value.terms ?? {};
  const filled = [value.zh, value.en, value.ja, value.ko, terms.zh, terms.en, terms.ja, terms.ko]
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  return new Set(filled).size >= 2;
}, {
  message: "At least two language terms are required"
});

const ImportExcelSchema = z.object({
  base64Content: z.string().min(1)
});

const BulkTermSchema = z.object({
  terms: z.array(AddTermSchema).min(1).max(100)
});

const UpdateTermSchema = z.object({
  zh: z.string().optional(),
  en: z.string().optional(),
  ja: z.string().optional(),
  ko: z.string().optional(),
  terms: LanguageTermMapSchema,
  domain: z.string().optional(),
  sourceLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  targetLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  projectId: z.string().max(200).optional(),
  patentFamilyId: z.string().max(200).optional(),
  confidence: z.number().min(0).max(1).optional(),
  confirmationLevel: z.enum(["unreviewed", "suggested", "confirmed", "rejected"]).optional(),
  isPreferred: z.boolean().optional()
});

const ExtractEditTermSchema = z.object({
  sourceParagraph: z.string().optional().default(""),
  originalTarget: z.string().min(1),
  revisedTarget: z.string().min(1),
  sourceLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  targetLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  edits: z.array(z.object({
    before: z.string(),
    after: z.string()
  })).max(20).optional()
});

const ExtractSourceTermSchema = z.object({
  sourceText: z.string().min(1).max(80000),
  sourceLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  targetLanguage: z.enum(["zh", "en", "ja", "ko"]).optional(),
  maxTerms: z.number().int().min(3).max(50).optional()
});

@Controller("api/v1/terminology")
export class TermsController {
  constructor(
      private readonly termsService: TermsService,
      private readonly authService: AuthService,
      private readonly agentClientService: AgentClientService
  ) {}

  @Get()
  async getTerms(@Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      return { terms: await this.termsService.listTerms(user.orgId, user.id) };
  }

  @Post()
  async createTerm(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = AddTermSchema.parse(rawBody);

      return this.termsService.addTerm(user.orgId, user.id, parsed);
  }

  @Post("bulk")
  async createTermsBulk(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = BulkTermSchema.parse(rawBody);

      const terms = [];
      for (const term of parsed.terms) {
          terms.push(await this.termsService.addTerm(user.orgId, user.id, term));
      }
      return { terms, saved: terms.length };
  }

  @Patch(":id")
  async updateTerm(@Param("id") id: string, @Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = UpdateTermSchema.parse(rawBody);
      return this.termsService.updateTerm(user.orgId, user.id, id, parsed);
  }

  @Post("extract-edit")
  async extractTermFromEdit(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      await this.authService.requireAuth(request);
      const parsed = ExtractEditTermSchema.parse(rawBody);
      if (!parsed.sourceParagraph.trim()) return { terms: [] };

      return this.agentClientService.extractTerminologyFromEdit(parsed);
  }

  @Post("extract-source")
  async extractTermsFromSource(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = ExtractSourceTermSchema.parse(rawBody);
      const existingTerms = await this.termsService.listTerms(user.orgId, user.id);

      return this.agentClientService.extractTerminologyFromSource({
          ...parsed,
          existingTerminology: existingTerms.map((term) => ({
              terms: term.terms,
              zh: term.zh,
              en: term.en,
              ja: term.ja,
              ko: term.ko,
          })),
      });
  }

  @Post("import")
  async importTerms(@Body() rawBody: unknown, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      const parsed = ImportExcelSchema.parse(rawBody);

      return this.termsService.importDictionary(user.orgId, user.id, parsed.base64Content);
  }

  @Delete(":id")
  async deleteTerm(@Param("id") id: string, @Req() request: FastifyRequest) {
      const user = await this.authService.requireAuth(request);
      return this.termsService.deleteTerm(user.orgId, user.id, id);
  }

  // INTERNAL endpoint for agent-orchestrator to fetch terminology without user auth.
  // Requires userId so a personal glossary never leaks across users in the same org.
  @Get("internal")
  async getTermsInternal(@Query("orgId") orgId: string, @Query("userId") userId: string) {
      if (!orgId || !userId) return { terms: [] };
      return { terms: await this.termsService.listTerms(orgId, userId) };
  }
}
