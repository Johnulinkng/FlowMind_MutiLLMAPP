import { Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Queue, Worker, Job } from "bullmq";
import * as Redis from "ioredis";
import * as crypto from "node:crypto";
import { EventEmitter } from "node:events";

import { DocumentsService } from "./documents.service";
import { TermsService } from "../terminology/terms.service";
import {
  StoreService,
  type StoredTranslation,
  type StoredTranslationJob,
  type StoredTranslationJobSegment,
  type StoredTerm,
} from "../storage/store.service";

export type TranslationJobStatus = "queued" | "running" | "failed" | "completed" | "cancelled";
export type TranslationLang = "zh" | "en";

interface TranslationJobPayload {
  jobId: string;
  resumeOnly?: boolean;
}

interface SegmentContext {
  chapterPath: string;
  prevSummaries: string[];
  nextSummaries: string[];
  localChapterHeadings: string[];
}

interface SegmentBuildResult {
  segmentId: string;
  order: number;
  type: "heading" | "paragraph" | "list_item" | "table_row";
  source: string;
  chapterPath: string;
}

interface GlossaryRule {
  source: string;
  target: string;
}

interface BatchItem {
  batchId: string;
  segmentIds: string[];
}

interface BatchResult {
  translated: Record<string, string>;
  failedIds: string[];
}

const TRANSLATION_MODEL = process.env.TRANSLATION_MODEL || "gpt-5.4";
const TRANSLATION_MAX_INPUT_TOKENS = Number(process.env.TRANSLATION_MAX_INPUT_TOKENS || 4500);
const TRANSLATION_RESERVED_OUTPUT_TOKENS = Number(process.env.TRANSLATION_RESERVED_OUTPUT_TOKENS || 1500);
const TRANSLATION_BATCH_CONCURRENCY = Number(process.env.TRANSLATION_BATCH_CONCURRENCY || 2);
const TRANSLATION_BATCH_MAX_RETRY = Number(process.env.TRANSLATION_BATCH_MAX_RETRY || 3);
const TRANSLATION_CORRECTION_RETRY = Number(process.env.TRANSLATION_CORRECTION_RETRY || 1);

@Injectable()
export class TranslationJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly queueName = "translationQueue";
  private readonly connection: Redis.Redis;
  private readonly queue: Queue<TranslationJobPayload>;
  private worker!: Worker<TranslationJobPayload>;
  private readonly jobEventEmitters = new Map<string, EventEmitter>();

  constructor(
    private readonly store: StoreService,
    private readonly documentsService: DocumentsService,
    private readonly termsService: TermsService,
  ) {
    this.connection = new Redis.default(process.env.REDIS_URL || "redis://localhost:6379", {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue<TranslationJobPayload>(this.queueName, { connection: this.connection });
  }

  async onModuleInit() {
    this.worker = new Worker<TranslationJobPayload>(
      this.queueName,
      async (job: Job<TranslationJobPayload>) => {
        await this.processQueuedJob(job.data);
      },
      {
        connection: this.connection,
        concurrency: 2,
      },
    );
  }

  async onModuleDestroy() {
    await this.queue.close();
    await this.worker?.close();
    await this.connection.quit();
  }

  async createTranslationJob(params: {
    caseId: string;
    docId: string;
    lawyerId: string;
    orgId: string;
    sourceLang?: "auto" | "zh" | "en";
    targetLang?: TranslationLang;
  }) {
    const { caseId, docId, lawyerId, orgId } = params;
    const sourceLang = params.sourceLang || "auto";

    const doc = await this.documentsService.getDocumentRecord(docId);
    if (doc.caseId !== caseId || doc.lawyerId !== lawyerId) {
      throw new NotFoundException("Document not found in current case");
    }

    const sourceText = await this.documentsService.getDocumentText(docId);
    if (!sourceText || sourceText.trim().length === 0) {
      throw new NotFoundException("Document text is empty or not ready");
    }

    const targetLang = params.targetLang || detectTargetLanguage(sourceText);
    const builtSegments = buildSegments(sourceText);
    if (builtSegments.length === 0) {
      throw new NotFoundException("No translatable segments found in document");
    }

    const now = new Date().toISOString();
    const jobId = createId("trjob");
    const jobRecord: StoredTranslationJob = {
      id: jobId,
      caseId,
      docId,
      lawyerId,
      orgId,
      sourceLang,
      targetLang,
      status: "queued",
      totalSegments: builtSegments.length,
      doneSegments: 0,
      failedSegmentIds: [],
      startedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const segmentDocs: StoredTranslationJobSegment[] = builtSegments.map((seg) => ({
      id: createId("trseg"),
      jobId,
      segmentId: seg.segmentId,
      order: seg.order,
      type: seg.type,
      source: seg.source,
      target: "",
      status: "pending",
      batchId: null,
      retryCount: 0,
      chapterPath: seg.chapterPath,
      checksum: checksum(seg.source),
      updatedAt: now,
    }));

    await this.store.translationJobs.insertOne(jobRecord);
    if (segmentDocs.length > 0) {
      await this.store.translationJobSegments.insertMany(segmentDocs, { ordered: true });
    }

    this.emitEvent(jobId, { type: "canvas_intent", data: { intent: "translation" } });
    this.emitEvent(jobId, {
      type: "segment_parsed",
      data: {
        total: segmentDocs.length,
        segmentsMeta: segmentDocs.map((s) => ({ id: s.segmentId, order: s.order, type: s.type, source: s.source })),
      },
    });
    this.emitEvent(jobId, {
      type: "translation_progress",
      data: { done: 0, total: segmentDocs.length, percent: 0 },
    });

    await this.queue.add("run-translation-job", { jobId }, {
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 100,
    });

    return { jobId, status: "queued" as const };
  }

  async getTranslationJob(caseId: string, jobId: string, lawyerId: string) {
    const job = await this.store.translationJobs.findOne({ id: jobId, caseId, lawyerId });
    if (!job) throw new NotFoundException("Translation job not found");

    const progress = {
      done: job.doneSegments,
      total: job.totalSegments,
      percent: job.totalSegments > 0 ? Math.round((job.doneSegments / job.totalSegments) * 100) : 100,
    };

    return {
      jobId: job.id,
      status: job.status,
      progress,
      failedSegments: job.failedSegmentIds,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      error: job.error || "",
    };
  }

  async resumeTranslationJob(caseId: string, jobId: string, lawyerId: string) {
    const job = await this.store.translationJobs.findOne({ id: jobId, caseId, lawyerId });
    if (!job) throw new NotFoundException("Translation job not found");

    if (job.status === "queued" || job.status === "running") {
      return { jobId, status: job.status };
    }

    const failed = await this.store.translationJobSegments
      .find({ jobId, status: "failed" })
      .toArray();

    if (failed.length === 0 && job.status === "completed") {
      return { jobId, status: "completed" as const };
    }

    if (failed.length > 0) {
      await this.store.translationJobSegments.updateMany(
        { jobId, status: "failed" },
        {
          $set: {
            status: "pending",
            batchId: null,
            updatedAt: new Date().toISOString(),
          },
        },
      );
    }

    const translatedCount = await this.store.translationJobSegments.countDocuments({ jobId, status: "translated" });
    await this.store.translationJobs.updateOne(
      { id: jobId },
      {
        $set: {
          status: "queued",
          doneSegments: translatedCount,
          failedSegmentIds: [],
          updatedAt: new Date().toISOString(),
          error: "",
        },
      },
    );

    await this.queue.add("run-translation-job", { jobId, resumeOnly: true }, {
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 100,
    });

    return { jobId, status: "queued" as const };
  }

  subscribe(jobId: string, handler: (event: { type: string; data: any }) => void) {
    const emitter = this.getEmitter(jobId);
    emitter.on("event", handler);
    return () => emitter.off("event", handler);
  }

  async buildSnapshotEvents(caseId: string, jobId: string, lawyerId: string): Promise<Array<{ type: string; data: any }>> {
    const job = await this.store.translationJobs.findOne({ id: jobId, caseId, lawyerId });
    if (!job) throw new NotFoundException("Translation job not found");

    const segments = await this.store.translationJobSegments
      .find({ jobId })
      .sort({ order: 1 })
      .toArray();

    const sourceText = segments.map((s) => s.source).join("\n\n");
    const draftText = segments.filter((s) => s.status === "translated").map((s) => s.target || "").join("\n\n");
    const translated = segments.filter((s) => s.status === "translated");

    const events: Array<{ type: string; data: any }> = [
      { type: "canvas_intent", data: { intent: "translation" } },
      { type: "vfs_update", data: { path: "source.txt", content: sourceText } },
      {
        type: "segment_parsed",
        data: {
          total: segments.length,
          segmentsMeta: segments.map((s) => ({ id: s.segmentId, order: s.order, type: s.type, source: s.source })),
        },
      },
    ];

    for (const seg of translated) {
      events.push({
        type: "segment_translated",
        data: {
          id: seg.segmentId,
          order: seg.order,
          target: seg.target,
          batchId: seg.batchId || "batch_restore",
        },
      });
    }

    events.push({
      type: "translation_progress",
      data: {
        done: job.doneSegments,
        total: job.totalSegments,
        percent: job.totalSegments > 0 ? Math.round((job.doneSegments / job.totalSegments) * 100) : 100,
      },
    });

    if (draftText.trim().length > 0) {
      events.push({ type: "draft_snapshot", data: { text: draftText } });
      events.push({ type: "vfs_update", data: { path: "draft.txt", content: draftText } });
    }

    if (job.status === "failed") {
      events.push({
        type: "translation_failed",
        data: {
          reason: job.error || "Translation failed",
          failedSegmentIds: job.failedSegmentIds,
        },
      });
    }

    if (job.status === "completed") {
      events.push({ type: "done", data: {} });
    }

    return events;
  }

  private async processQueuedJob(payload: TranslationJobPayload) {
    const { jobId } = payload;
    const job = await this.store.translationJobs.findOne({ id: jobId });
    if (!job) return;

    const now = new Date().toISOString();
    await this.store.translationJobs.updateOne(
      { id: jobId },
      {
        $set: {
          status: "running",
          startedAt: job.startedAt || now,
          updatedAt: now,
          error: "",
        },
      },
    );

    const allSegments = await this.store.translationJobSegments
      .find({ jobId })
      .sort({ order: 1 })
      .toArray();

    if (allSegments.length === 0) {
      await this.failJob(jobId, "No segments found for translation job", []);
      return;
    }

    this.emitEvent(jobId, { type: "canvas_intent", data: { intent: "translation" } });
    this.emitEvent(jobId, {
      type: "segment_parsed",
      data: {
        total: allSegments.length,
        segmentsMeta: allSegments.map((s) => ({ id: s.segmentId, order: s.order, type: s.type, source: s.source })),
      },
    });

    const sourceText = allSegments.map((s) => s.source).join("\n\n");
    this.emitEvent(jobId, { type: "vfs_update", data: { path: "source.txt", content: sourceText } });

    const terms = await this.termsService.listTerms(job.orgId, 5000);

    let translatedDone = allSegments.filter((s) => s.status === "translated").length;
    const failedIds = new Set<string>();

    const pending = allSegments.filter((s) => s.status !== "translated");
    const batches = buildBatches(allSegments, pending);

    await runWithConcurrency(
      batches,
      async (batch) => {
        const batchSegments = batch.segmentIds
          .map((segmentId) => allSegments.find((s) => s.segmentId === segmentId))
          .filter(Boolean) as StoredTranslationJobSegment[];

        if (batchSegments.length === 0) return;

        let result: BatchResult | null = null;
        let attempt = 0;
        let batchErr: any = null;

        while (attempt < TRANSLATION_BATCH_MAX_RETRY) {
          attempt += 1;
          try {
            result = await this.translateOneBatch({
              batch,
              batchSegments,
              allSegments,
              targetLang: job.targetLang,
              terms,
            });
            batchErr = null;
            break;
          } catch (err: any) {
            batchErr = err;
            if (attempt >= TRANSLATION_BATCH_MAX_RETRY) break;
            await sleep(300 * attempt);
          }
        }

        if (!result) {
          const failedSegmentIds = batchSegments.map((s) => s.segmentId);
          for (const segmentId of failedSegmentIds) failedIds.add(segmentId);
          await this.markSegmentsFailed(jobId, failedSegmentIds, batch.batchId, batchErr?.message || "Batch translation failed");
          return;
        }

        const updates = Object.entries(result.translated).map(([segmentId, target]) => ({ segmentId, target }));
        if (updates.length > 0) {
          const updatedAt = new Date().toISOString();
          await this.store.translationJobSegments.bulkWrite(
            updates.map((item) => ({
              updateOne: {
                filter: { jobId, segmentId: item.segmentId },
                update: {
                  $set: {
                    target: item.target,
                    status: "translated",
                    batchId: batch.batchId,
                    updatedAt,
                  },
                  $inc: { retryCount: 1 },
                },
              },
            })),
            { ordered: false },
          );

          for (const item of updates) {
            const seg = allSegments.find((s) => s.segmentId === item.segmentId);
            this.emitEvent(jobId, {
              type: "segment_translated",
              data: {
                id: item.segmentId,
                order: seg?.order ?? 0,
                target: item.target,
                batchId: batch.batchId,
              },
            });
          }
        }

        if (result.failedIds.length > 0) {
          for (const segmentId of result.failedIds) failedIds.add(segmentId);
          await this.markSegmentsFailed(jobId, result.failedIds, batch.batchId, "Missing segment translation output");
        }

        translatedDone += updates.length;
        await this.store.translationJobs.updateOne(
          { id: jobId },
          {
            $set: {
              doneSegments: translatedDone,
              failedSegmentIds: Array.from(failedIds),
              updatedAt: new Date().toISOString(),
            },
          },
        );

        this.emitEvent(jobId, {
          type: "translation_progress",
          data: {
            done: translatedDone,
            total: allSegments.length,
            percent: allSegments.length > 0 ? Math.round((translatedDone / allSegments.length) * 100) : 100,
          },
        });

        const draftSnapshot = await this.buildDraftSnapshot(jobId);
        this.emitEvent(jobId, { type: "draft_snapshot", data: { text: draftSnapshot } });
      },
      TRANSLATION_BATCH_CONCURRENCY,
    );

    const finalSegments = await this.store.translationJobSegments.find({ jobId }).sort({ order: 1 }).toArray();
    const finalFailed = finalSegments.filter((s) => s.status !== "translated").map((s) => s.segmentId);

    if (finalFailed.length > 0) {
      await this.failJob(jobId, "Some segments failed after retries", finalFailed);
      return;
    }

    const draft = finalSegments.map((s) => s.target).join("\n\n");

    await this.persistCompatibilityTranslation(job, finalSegments);

    await this.store.translationJobs.updateOne(
      { id: jobId },
      {
        $set: {
          status: "completed",
          doneSegments: finalSegments.length,
          failedSegmentIds: [],
          updatedAt: new Date().toISOString(),
          error: "",
        },
      },
    );

    this.emitEvent(jobId, { type: "vfs_update", data: { path: "draft.txt", content: draft } });
    this.emitEvent(jobId, { type: "draft_snapshot", data: { text: draft } });
    this.emitEvent(jobId, {
      type: "translation_progress",
      data: { done: finalSegments.length, total: finalSegments.length, percent: 100 },
    });
    this.emitEvent(jobId, { type: "done", data: {} });
  }

  private async translateOneBatch(params: {
    batch: BatchItem;
    batchSegments: StoredTranslationJobSegment[];
    allSegments: StoredTranslationJobSegment[];
    targetLang: TranslationLang;
    terms: StoredTerm[];
  }): Promise<BatchResult> {
    const { batch, batchSegments, allSegments, targetLang, terms } = params;
    const context = buildBatchContext(batchSegments, allSegments);
    const glossary = selectGlossaryRules(terms, targetLang, [
      ...batchSegments.map((s) => s.source),
      ...context.prevSummaries,
      ...context.nextSummaries,
    ].join("\n"));

    const firstPass = await translateBatchCall({
      batchId: batch.batchId,
      targetLang,
      segments: batchSegments,
      context,
      glossary,
      strictSegmentIds: [],
    });

    let translated = { ...firstPass };

    const violations = collectGlossaryViolations(batchSegments, translated, glossary);
    if (violations.length > 0 && TRANSLATION_CORRECTION_RETRY > 0) {
      const correctionTargets = batchSegments.filter((s) => violations.includes(s.segmentId));
      const corrected = await translateBatchCall({
        batchId: `${batch.batchId}_fix`,
        targetLang,
        segments: correctionTargets,
        context,
        glossary,
        strictSegmentIds: correctionTargets.map((s) => s.segmentId),
      });
      translated = { ...translated, ...corrected };
    }

    const failedIds = batchSegments
      .filter((s) => {
        const value = translated[s.segmentId];
        return !value || value.trim().length === 0;
      })
      .map((s) => s.segmentId);

    return { translated, failedIds };
  }

  private async markSegmentsFailed(jobId: string, segmentIds: string[], batchId: string, reason: string) {
    if (segmentIds.length === 0) return;

    await this.store.translationJobSegments.updateMany(
      { jobId, segmentId: { $in: segmentIds } },
      {
        $set: {
          status: "failed",
          batchId,
          updatedAt: new Date().toISOString(),
        },
        $inc: { retryCount: 1 },
      },
    );

    this.emitEvent(jobId, {
      type: "translation_failed",
      data: {
        reason,
        failedSegmentIds: segmentIds,
      },
    });
  }

  private async failJob(jobId: string, reason: string, failedSegmentIds: string[]) {
    await this.store.translationJobs.updateOne(
      { id: jobId },
      {
        $set: {
          status: "failed",
          failedSegmentIds,
          error: reason,
          updatedAt: new Date().toISOString(),
        },
      },
    );

    this.emitEvent(jobId, {
      type: "translation_failed",
      data: {
        reason,
        failedSegmentIds,
      },
    });
    this.emitEvent(jobId, { type: "done", data: {} });
  }

  private async buildDraftSnapshot(jobId: string) {
    const translatedSegments = await this.store.translationJobSegments
      .find({ jobId, status: "translated" })
      .sort({ order: 1 })
      .toArray();
    return translatedSegments.map((s) => s.target).join("\n\n");
  }

  private async persistCompatibilityTranslation(job: StoredTranslationJob, segments: StoredTranslationJobSegment[]) {
    const existing = await this.store.translations.findOne(
      { documentId: job.docId },
      { sort: { version: -1 } },
    );

    const nextVersion = (existing?.version || 0) + 1;
    const record: StoredTranslation = {
      id: createId("translation"),
      documentId: job.docId,
      srcLang: job.sourceLang,
      tgtLang: job.targetLang,
      sections: segments.map((s) => ({
        id: s.segmentId,
        source: s.source,
        target: s.target,
        status: "translated",
      })),
      version: nextVersion,
    };

    await this.store.translations.insertOne(record);
  }

  private getEmitter(jobId: string) {
    const found = this.jobEventEmitters.get(jobId);
    if (found) return found;
    const emitter = new EventEmitter();
    this.jobEventEmitters.set(jobId, emitter);
    return emitter;
  }

  private emitEvent(jobId: string, event: { type: string; data: any }) {
    this.getEmitter(jobId).emit("event", event);
  }
}

function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function checksum(input: string) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function isHeading(line: string): { yes: boolean; level?: number } {
  const hash = line.match(/^\s*(#{1,6})\s+\S/);
  if (hash) return { yes: true, level: (hash[1] ?? "").length };
  if (/^\s*(?:第[一二三四五六七八九十百千]+[章节条款]|article\s+[ivx0-9a-z]+)/i.test(line)) {
    return { yes: true, level: 2 };
  }
  return { yes: false };
}

function detectListKind(line: string): "ordered" | "unordered" | "chinese_ordered" | null {
  if (/^\s*[-*+]\s+\S/.test(line)) return "unordered";
  if (/^\s*\d+[.)]\s+\S/.test(line)) return "ordered";
  if (/^\s*[一二三四五六七八九十百千]+[、.)]\s+\S/.test(line)) return "chinese_ordered";
  return null;
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

function createSegment(
  source: string,
  order: number,
  type: "heading" | "paragraph" | "list_item" | "table_row",
  chapterPath: string,
): SegmentBuildResult {
  const idx = String(order + 1).padStart(6, "0");
  return {
    segmentId: `seg_${idx}`,
    order,
    type,
    source: source.trim(),
    chapterPath,
  };
}

export function buildSegments(sourceText: string): SegmentBuildResult[] {
  const text = normalizeText(sourceText);
  if (!text) return [];

  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const segments: SegmentBuildResult[] = [];
  const headingStack: string[] = [];
  let order = 0;

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    if (lines.length === 1) {
      const heading = isHeading(lines[0]!);
      if (heading.yes) {
        const level = Math.max(1, heading.level ?? 2);
        while (headingStack.length >= level) headingStack.pop();
        headingStack.push(lines[0]!);
        segments.push(createSegment(lines[0]!, order++, "heading", headingStack.join(" > ")));
        continue;
      }
    }

    const chapterPath = headingStack.length > 0 ? headingStack.join(" > ") : "(root)";

    if (lines.every(isTableRow)) {
      for (const line of lines) {
        segments.push(createSegment(line, order++, "table_row", chapterPath));
      }
      continue;
    }

    const allList = lines.every((line) => detectListKind(line));
    if (allList) {
      for (const line of lines) {
        segments.push(createSegment(line, order++, "list_item", chapterPath));
      }
      continue;
    }

    segments.push(createSegment(lines.join("\n"), order++, "paragraph", chapterPath));
  }

  return segments;
}

function estimateTokens(text: string): number {
  const asciiWords = (text.match(/[A-Za-z0-9]+/g) ?? []).length;
  const cjkChars = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  const others = Math.max(0, text.length - cjkChars);
  return Math.ceil(asciiWords * 1.3 + cjkChars * 1.05 + others * 0.25);
}

export function buildBatches(allSegments: StoredTranslationJobSegment[], pending: StoredTranslationJobSegment[]): BatchItem[] {
  const budget = Math.max(500, TRANSLATION_MAX_INPUT_TOKENS - TRANSLATION_RESERVED_OUTPUT_TOKENS);
  const byId = new Map(allSegments.map((s) => [s.segmentId, s]));
  const sortedPending = [...pending].sort((a, b) => a.order - b.order);

  const batches: BatchItem[] = [];
  let cursor = 0;
  let batchNum = 1;

  while (cursor < sortedPending.length) {
    const ids: string[] = [];
    let tokenSum = 0;

    while (cursor < sortedPending.length) {
      const seg = sortedPending[cursor]!;
      const actual = byId.get(seg.segmentId) ?? seg;
      const next = estimateTokens(actual.source) + 64;
      if (ids.length > 0 && tokenSum + next > budget) break;
      ids.push(seg.segmentId);
      tokenSum += next;
      cursor += 1;
    }

    if (ids.length === 0) {
      ids.push(sortedPending[cursor]!.segmentId);
      cursor += 1;
    }

    batches.push({
      batchId: `batch_${String(batchNum).padStart(4, "0")}`,
      segmentIds: ids,
    });
    batchNum += 1;
  }

  return batches;
}

export function buildBatchContext(batchSegments: StoredTranslationJobSegment[], allSegments: StoredTranslationJobSegment[]): SegmentContext {
  const sortedAll = [...allSegments].sort((a, b) => a.order - b.order);
  const minOrder = Math.min(...batchSegments.map((s) => s.order));
  const maxOrder = Math.max(...batchSegments.map((s) => s.order));

  const prev = sortedAll.filter((s) => s.order < minOrder).slice(-2).map((s) => truncateForSummary(s.source));
  const next = sortedAll.filter((s) => s.order > maxOrder).slice(0, 2).map((s) => truncateForSummary(s.source));

  const curChapter = batchSegments[0]?.chapterPath || "(root)";
  const headingRows = sortedAll.filter((s) => s.type === "heading");
  const localHeadingSet = new Set<string>();
  for (const h of headingRows) {
    if (h.chapterPath === curChapter || curChapter.startsWith(h.chapterPath) || h.chapterPath.startsWith(curChapter)) {
      localHeadingSet.add(h.source);
    }
  }

  if (localHeadingSet.size === 0 && curChapter !== "(root)") {
    const parts = curChapter.split(" > ").filter(Boolean);
    for (const p of parts.slice(-2)) localHeadingSet.add(p);
  }

  return {
    chapterPath: curChapter,
    prevSummaries: prev,
    nextSummaries: next,
    localChapterHeadings: Array.from(localHeadingSet).slice(0, 3),
  };
}

function truncateForSummary(text: string, max = 80): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 3)}...`;
}

export function detectTargetLanguage(sourceText: string): TranslationLang {
  const cjk = (sourceText.match(/[\u3400-\u9fff]/g) ?? []).length;
  const ascii = (sourceText.match(/[A-Za-z]/g) ?? []).length;
  return cjk > ascii ? "en" : "zh";
}

export function selectGlossaryRules(terms: StoredTerm[], targetLang: TranslationLang, sourceText: string): GlossaryRule[] {
  if (terms.length === 0 || !sourceText) return [];

  const lowerSource = sourceText.toLowerCase();
  const rules: GlossaryRule[] = [];

  for (const term of terms) {
    const source = targetLang === "zh" ? term.en : term.zh;
    const target = targetLang === "zh" ? term.zh : term.en;
    if (!source || !target) continue;
    if (lowerSource.includes(source.toLowerCase())) {
      rules.push({ source, target });
    }
  }

  rules.sort((a, b) => b.source.length - a.source.length);
  return rules.slice(0, 120);
}

function collectGlossaryViolations(
  batchSegments: StoredTranslationJobSegment[],
  translated: Record<string, string>,
  glossary: GlossaryRule[],
): string[] {
  if (glossary.length === 0) return [];

  const violated: string[] = [];
  for (const seg of batchSegments) {
    const tgt = translated[seg.segmentId] || "";
    if (!tgt) continue;
    const srcLower = seg.source.toLowerCase();
    const tgtLower = tgt.toLowerCase();

    for (const rule of glossary) {
      if (!srcLower.includes(rule.source.toLowerCase())) continue;
      if (!tgtLower.includes(rule.target.toLowerCase())) {
        violated.push(seg.segmentId);
        break;
      }
    }
  }

  return violated;
}

async function translateBatchCall(params: {
  batchId: string;
  targetLang: TranslationLang;
  segments: StoredTranslationJobSegment[];
  context: SegmentContext;
  glossary: GlossaryRule[];
  strictSegmentIds: string[];
}): Promise<Record<string, string>> {
  const { batchId, targetLang, segments, context, glossary, strictSegmentIds } = params;

  const glossaryText = glossary.length > 0
    ? glossary.map((g) => `- ${g.source} => ${g.target}`).join("\n")
    : "(empty)";

  const strictText = strictSegmentIds.length > 0
    ? `You are correcting glossary violations. These segment ids must strictly follow glossary: ${strictSegmentIds.join(", ")}.`
    : "";

  const systemPrompt = [
    "You are a strict legal translator for long documents.",
    "Translate segment-by-segment with exact 1:1 alignment.",
    "Never merge or split segments.",
    "Preserve markdown markers and table row structure exactly.",
    targetLang === "zh" ? "Target language: Chinese." : "Target language: English.",
    "Output valid JSON only: {\"segments\":[{\"id\":\"...\",\"target\":\"...\"}]}",
    strictText,
  ].join(" ");

  const payload = {
    task: "Translate each segment into target language while preserving legal wording and strict one-to-one alignment.",
    batchId,
    chapterPath: context.chapterPath,
    localChapterHeadings: context.localChapterHeadings,
    previousContext: context.prevSummaries,
    nextContext: context.nextSummaries,
    glossary,
    glossaryRules: [
      "If a glossary source term appears in segment source, output MUST include the mapped target term.",
      "Do not invent glossary entries not provided.",
      "Never output source language text unless it is an immutable legal token or identifier.",
    ],
    segments: segments.map((s) => ({
      id: s.segmentId,
      order: s.order,
      type: s.type,
      source: s.source,
      chapterPath: s.chapterPath,
    })),
    outputSchema: { segments: [{ id: "seg_000001", target: "..." }] },
  };

  const raw = await callLiteLLM(systemPrompt, JSON.stringify(payload), TRANSLATION_RESERVED_OUTPUT_TOKENS + 800);
  const parsed = stableJsonParse(raw);

  if (!Array.isArray(parsed?.segments)) {
    throw new Error("Invalid translation batch payload");
  }

  const out: Record<string, string> = {};
  for (const row of parsed.segments) {
    if (!row || typeof row.id !== "string" || typeof row.target !== "string") continue;
    out[row.id] = row.target.trim();
  }

  return out;
}

async function callLiteLLM(systemPrompt: string, userPayload: string, maxTokens: number): Promise<string> {
  const baseUrl = process.env.LITELLM_PROXY_BASE_URL || "http://127.0.0.1:4000";
  const masterKey = process.env.LITELLM_MASTER_KEY || "change-this-litellm-master-key";

  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${masterKey}`,
    },
    body: JSON.stringify({
      model: TRANSLATION_MODEL,
      temperature: 0.1,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPayload },
      ],
    }),
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Translation model error ${response.status}: ${text}`);
  }

  const json = await response.json();
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error("Empty translation response");
  }
  return content;
}

function stableJsonParse(raw: string): any {
  const stripped = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
  const first = stripped.indexOf("{");
  const last = stripped.lastIndexOf("}");
  const candidate = first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped;

  try {
    return JSON.parse(candidate);
  } catch {
    let escaped = "";
    let inString = false;
    let backslash = false;
    for (const ch of candidate) {
      if (backslash) {
        escaped += ch;
        backslash = false;
        continue;
      }
      if (ch === "\\") {
        escaped += ch;
        backslash = true;
        continue;
      }
      if (ch === "\"") {
        inString = !inString;
        escaped += ch;
        continue;
      }
      if (inString && ch < " ") {
        if (ch === "\n") escaped += "\\n";
        else if (ch === "\r") escaped += "\\r";
        else if (ch === "\t") escaped += "\\t";
        continue;
      }
      escaped += ch;
    }
    return JSON.parse(escaped);
  }
}

async function runWithConcurrency<T>(
  items: T[],
  worker: (item: T) => Promise<void>,
  concurrency: number,
): Promise<void> {
  let index = 0;
  const run = async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      if (typeof current === "undefined") continue;
      await worker(current);
    }
  };

  const slots = Array.from({ length: Math.max(1, concurrency) }, () => run());
  await Promise.all(slots);
}
