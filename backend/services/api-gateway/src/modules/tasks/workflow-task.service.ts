import { ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from "@nestjs/common";
import * as crypto from "node:crypto";

import {
  StoreService,
  type StoredWorkflowTask,
  type WorkflowStageStatus,
  type WorkflowTaskStatus,
} from "../storage/store.service";

const TASK_VERSION = "legal-workflow-v1";
const LEASE_MS = 90_000;
const AWAITING_INPUT_TIMEOUT_MS = Math.max(
  60_000,
  Number(process.env.WORKFLOW_AWAITING_INPUT_TIMEOUT_MS || 24 * 60 * 60 * 1000),
);
const MAX_PERSISTED_EVENT_BYTES = 24_000;
const TERMINAL_STATUSES = new Set<WorkflowTaskStatus>([
  "success",
  "degraded",
  "failed",
  "review_required",
  "cancelled",
]);
const TERMINAL_STAGE_STATUSES: WorkflowStageStatus[] = ["success", "degraded", "failed", "review_required", "cancelled"];

export interface CreateWorkflowTaskInput {
  idempotencyKey: string;
  orgId: string;
  userId: string;
  query: string;
  sessionId?: string;
  caseId?: string;
}

@Injectable()
export class WorkflowTaskService implements OnApplicationBootstrap {
  constructor(private readonly store: StoreService) {}

  async onApplicationBootstrap() {
    const now = new Date();
    await this.store.workflowTasks.updateMany(
      { status: "running", leaseUntil: { $lte: now } },
      {
        $set: {
          status: "retryable",
          updatedAt: now.toISOString(),
          error: {
            code: "EXECUTION_LEASE_EXPIRED",
            message: "The previous worker stopped before the task reached a terminal state.",
            retryable: true,
          },
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "" },
      },
    );
    await this.expireAwaitingInput(now);
    await this.repairFalseMissingTerminalDegradations();
  }

  /**
   * Repairs the narrow historical race where a stale `running` write landed after
   * a stage had already completed. Only tasks whose successful outcome was
   * downgraded solely by the synthetic missing-terminal marker are eligible.
   */
  private async repairFalseMissingTerminalDegradations() {
    const candidates = await this.store.workflowTasks.find({
      status: "degraded",
      "outcome.status": "success",
      "outcome.stageFinalization": "degraded_missing_terminal_event",
    }).limit(200).toArray();

    for (const task of candidates) {
      const unresolvedStages = Array.isArray(task.outcome?.unresolvedStages)
        ? task.outcome.unresolvedStages.filter((value): value is string => typeof value === "string")
        : [];
      if (unresolvedStages.length === 0) continue;

      const isFalseDegradation = unresolvedStages.every((stageName) => {
        const stage = task.stages?.[stageName];
        const done = Number(stage?.detail?.done);
        const total = Number(stage?.detail?.total);
        const completedProgress = Number.isFinite(done) && Number.isFinite(total) && total > 0 && done >= total;
        const exactTranslationProvesOcrCompletion = stageName === "ocr"
          && task.stages?.file_parsing?.status === "success"
          && task.stages?.translation?.status === "success";
        return stage?.error?.code === "STAGE_TERMINATED_WITHOUT_FINAL_EVENT"
          && (completedProgress || exactTranslationProvesOcrCompletion);
      });
      if (!isFalseDegradation) continue;

      const now = new Date().toISOString();
      const repairedOutcome = { ...(task.outcome || {}) };
      delete repairedOutcome.unresolvedStages;
      delete repairedOutcome.stageFinalization;
      const set: Record<string, unknown> = {
        status: "success",
        outcome: repairedOutcome,
        updatedAt: now,
      };
      const unset: Record<string, ""> = {};
      for (const stageName of unresolvedStages) {
        set[`stages.${stageName}.status`] = "success";
        set[`stages.${stageName}.finishedAt`] = task.stages?.[stageName]?.finishedAt || task.finishedAt || now;
        unset[`stages.${stageName}.error`] = "";
      }
      const result = await this.store.workflowTasks.updateOne(
        { id: task.id, status: "degraded", "outcome.stageFinalization": "degraded_missing_terminal_event" },
        { $set: set, $unset: unset },
      );
      if (result.modifiedCount > 0) {
        await this.recordEvent(task.id, "task_status_repaired", {
          status: "success",
          reason: "completed_stage_missing_terminal_event",
          repairedStages: unresolvedStages,
        });
      }
    }
  }

  isTerminal(status: WorkflowTaskStatus) {
    return TERMINAL_STATUSES.has(status);
  }

  async create(input: CreateWorkflowTaskInput): Promise<{ task: StoredWorkflowTask; created: boolean }> {
    const query = input.query.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!query) throw new ConflictException("A non-empty query is required to create a workflow task.");
    if (!idempotencyKey) throw new ConflictException("An idempotency key is required.");

    const queryHash = this.hash(`${query}\n${input.sessionId || ""}\n${input.caseId || ""}`);
    const existing = await this.store.workflowTasks.findOne({
      userId: input.userId,
      idempotencyKey,
    });
    if (existing) {
      if (existing.queryHash !== queryHash) {
        throw new ConflictException("This idempotency key was already used for a different request.");
      }
      return { task: existing, created: false };
    }

    const now = new Date().toISOString();
    const task: StoredWorkflowTask = {
      id: `task_${crypto.randomUUID().replace(/-/g, "")}`,
      idempotencyKey,
      queryHash,
      orgId: input.orgId,
      userId: input.userId,
      query,
      caseId: input.caseId,
      sessionId: input.sessionId,
      threadId: `thread_${crypto.randomUUID().replace(/-/g, "")}`,
      status: "queued",
      stages: {},
      attempt: 0,
      maxAttempts: 3,
      audit: { taskVersion: TASK_VERSION },
      createdAt: now,
      updatedAt: now,
    };

    try {
      await this.store.workflowTasks.insertOne(task);
      await this.recordEvent(task.id, "task_created", {
        status: task.status,
        sessionId: task.sessionId,
        caseId: task.caseId,
      });
      return { task, created: true };
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      const raced = await this.store.workflowTasks.findOne({ userId: input.userId, idempotencyKey });
      if (!raced || raced.queryHash !== queryHash) {
        throw new ConflictException("This idempotency key was already used for a different request.");
      }
      return { task: raced, created: false };
    }
  }

  async getOwned(taskId: string, userId: string) {
    const task = await this.store.workflowTasks.findOne({ id: taskId, userId });
    if (!task) throw new NotFoundException("Workflow task not found.");
    return task;
  }

  async listOwned(userId: string, sessionId?: string, limit = 20) {
    const filter: Record<string, unknown> = { userId };
    if (sessionId) filter.sessionId = sessionId;
    return this.store.workflowTasks.find(filter).sort({ updatedAt: -1 }).limit(Math.min(Math.max(limit, 1), 100)).toArray();
  }

  async recoverExpiredLease(task: StoredWorkflowTask) {
    if (task.status !== "running" || !task.leaseUntil || task.leaseUntil.getTime() > Date.now()) return task;
    await this.store.workflowTasks.updateOne(
      { id: task.id, status: "running", leaseUntil: { $lte: new Date() } },
      {
        $set: {
          status: "retryable",
          updatedAt: new Date().toISOString(),
          error: {
            code: "EXECUTION_LEASE_EXPIRED",
            message: "The previous execution lease expired; the task can be resumed.",
            retryable: true,
          },
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "" },
      },
    );
    return (await this.store.workflowTasks.findOne({ id: task.id })) || task;
  }

  async listRunnable(limit = 20) {
    const now = new Date();
    await this.expireAwaitingInput(now);
    await this.store.workflowTasks.updateMany(
      { status: "running", leaseUntil: { $lte: now } },
      {
        $set: {
          status: "retryable",
          updatedAt: now.toISOString(),
          error: {
            code: "EXECUTION_LEASE_EXPIRED",
            message: "The previous worker stopped before the task reached a terminal state.",
            retryable: true,
          },
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "" },
      },
    );
    return this.store.workflowTasks
      .find({ status: { $in: ["queued", "retryable"] } })
      .sort({ createdAt: 1 })
      .limit(Math.min(Math.max(limit, 1), 100))
      .toArray();
  }

  async claim(taskId: string, userId: string, leaseOwner: string) {
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    const executionId = `exec_${crypto.randomUUID().replace(/-/g, "")}`;
    const result = await this.store.workflowTasks.findOneAndUpdate(
      {
        id: taskId,
        userId,
        $or: [
          { status: { $in: ["queued", "retryable"] } },
          { status: "running", leaseUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          status: "running",
          leaseUntil,
          leaseOwner,
          executionId,
          startedAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
        $inc: { attempt: 1 },
        $unset: { error: "", finishedAt: "", awaitingInputUntil: "" },
      },
      { returnDocument: "after" },
    );
    if (!result) return null;
    await this.recordEvent(taskId, "task_status", { status: "running", attempt: result.attempt });
    return result;
  }

  async renewLease(taskId: string, executionId: string) {
    const now = new Date();
    const result = await this.store.workflowTasks.updateOne(
      { id: taskId, status: "running", executionId },
      { $set: { leaseUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now.toISOString() } },
    );
    return result.modifiedCount === 1;
  }

  async isExecutionWritable(taskId: string, executionId: string) {
    return Boolean(await this.store.workflowTasks.findOne(
      { id: taskId, status: "running", executionId, leaseUntil: { $gt: new Date() } },
      { projection: { id: 1 } },
    ));
  }

  async attachSession(taskId: string, sessionId: string, caseId?: string) {
    const now = new Date().toISOString();
    const set: Record<string, unknown> = { sessionId, updatedAt: now };
    if (caseId) set.caseId = caseId;
    await this.store.workflowTasks.updateOne({ id: taskId }, { $set: set });
  }

  async markUserMessagePersisted(taskId: string) {
    await this.store.workflowTasks.updateOne(
      { id: taskId },
      { $set: { userMessagePersistedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } },
    );
  }

  async setIntent(taskId: string, intent: string, targetLanguage?: string | null) {
    const set: Record<string, unknown> = { intent, updatedAt: new Date().toISOString() };
    if (targetLanguage) set.targetLanguage = targetLanguage;
    await this.store.workflowTasks.updateOne({ id: taskId }, { $set: set });
    await this.recordEvent(taskId, "task_intent", { intent, targetLanguage: targetLanguage || undefined });
  }

  async setFileAudit(taskId: string, fileHashes: Array<{ docId: string; rawHash?: string; contentHash?: string }>) {
    await this.store.workflowTasks.updateOne(
      { id: taskId },
      { $set: { "audit.fileHashes": fileHashes, updatedAt: new Date().toISOString() } },
    );
  }

  async setRuntimeAudit(taskId: string, audit: {
    promptVersion?: string;
    modelVersions?: Record<string, string>;
    permission?: StoredWorkflowTask["audit"]["permission"];
    thirdPartyProcessing?: StoredWorkflowTask["audit"]["thirdPartyProcessing"];
  }) {
    const set: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (audit.promptVersion) set["audit.promptVersion"] = audit.promptVersion;
    if (audit.modelVersions) {
      set["audit.modelVersions"] = audit.modelVersions;
      set["audit.modelVersion"] = Object.values(audit.modelVersions).filter(Boolean).join(", ");
    }
    if (audit.permission) set["audit.permission"] = audit.permission;
    if (audit.thirdPartyProcessing) set["audit.thirdPartyProcessing"] = audit.thirdPartyProcessing;
    await this.store.workflowTasks.updateOne({ id: taskId }, { $set: set });
    await this.recordEvent(taskId, "runtime_audit", audit as Record<string, unknown>);
  }

  async updateStage(
    taskId: string,
    stage: string,
    status: WorkflowStageStatus,
    detail?: Record<string, unknown>,
    error?: { code: string; message: string },
    executionId?: string,
  ) {
    const now = new Date().toISOString();
    const task = await this.store.workflowTasks.findOne(
      { id: taskId },
      { projection: { attempt: 1, [`stages.${stage}`]: 1 } },
    );
    const attempt = task?.attempt || 1;
    const existingStage = task?.stages?.[stage];
    const value = {
      status,
      attempt,
      ...(status === "running"
        ? {
            startedAt: existingStage?.attempt === attempt && existingStage.startedAt
              ? existingStage.startedAt
              : now,
            heartbeatAt: now,
          }
        : {
            ...(existingStage?.startedAt ? { startedAt: existingStage.startedAt } : {}),
            heartbeatAt: now,
            finishedAt: now,
          }),
      ...(detail ? { detail } : {}),
      ...(error ? { error } : {}),
    };
    const result = await this.store.workflowTasks.updateOne(
      {
        id: taskId,
        status: { $nin: Array.from(TERMINAL_STATUSES) },
        ...(executionId ? { executionId } : {}),
        ...(status === "running"
          ? {
              $or: [
                { [`stages.${stage}.status`]: { $exists: false } },
                { [`stages.${stage}.status`]: { $nin: TERMINAL_STAGE_STATUSES } },
                { [`stages.${stage}.attempt`]: { $lt: attempt } },
              ],
            }
          : {}),
      },
      { $set: { currentStage: stage, [`stages.${stage}`]: value, updatedAt: now } },
    );
    if (result.modifiedCount > 0) {
      await this.recordEvent(taskId, "task_stage", { stage, status, detail, error });
    }
  }

  async saveTerminologyPreflight(taskId: string, status: WorkflowStageStatus, candidates: Array<Record<string, unknown>>, executionId?: string) {
    await this.store.workflowTasks.updateOne(
      { id: taskId, ...(executionId ? { executionId } : {}) },
      {
        $set: {
          terminologyPreflight: { status, candidates },
          updatedAt: new Date().toISOString(),
        },
      },
    );
    await this.recordEvent(taskId, "terminology_preflight", { status, candidates });
  }

  async awaitTerminologyInput(
    taskId: string,
    candidates: Array<Record<string, unknown>>,
    executionId?: string,
    detail?: Record<string, unknown>,
  ) {
    const now = new Date().toISOString();
    const awaitingInputUntil = new Date(Date.now() + AWAITING_INPUT_TIMEOUT_MS);
    await this.store.workflowTasks.updateOne(
      { id: taskId, status: "running", ...(executionId ? { executionId } : {}) },
      {
        $set: {
          status: "awaiting_input",
          currentStage: "terminology_preflight",
          terminologyPreflight: { status: "success", candidates },
          awaitingInputUntil,
          "stages.terminology_preflight": {
            status: "success",
            attempt: 1,
            finishedAt: now,
            detail: { candidateCount: candidates.length, awaitingConfirmation: true, ...(detail || {}) },
          },
          updatedAt: now,
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "" },
      },
    );
    await this.recordEvent(taskId, "terminology_preflight", {
      status: "success",
      candidates,
      awaitingConfirmation: true,
      awaitingInputUntil: awaitingInputUntil.toISOString(),
    });
    await this.recordEvent(taskId, "task_status", { status: "awaiting_input" });
  }

  async confirmTerminology(taskId: string, userId: string) {
    const task = await this.getOwned(taskId, userId);
    if (task.status !== "awaiting_input") {
      throw new ConflictException(`Task is not awaiting terminology input (status: ${task.status}).`);
    }
    const now = new Date().toISOString();
    await this.store.workflowTasks.updateOne(
      { id: taskId, userId, status: "awaiting_input" },
      {
        $set: {
          status: "retryable",
          "terminologyPreflight.confirmedAt": now,
          updatedAt: now,
        },
        $unset: { awaitingInputUntil: "" },
      },
    );
    await this.recordEvent(taskId, "task_status", { status: "retryable", terminologyConfirmed: true });
    return this.getOwned(taskId, userId);
  }

  async complete(taskId: string, status: Extract<WorkflowTaskStatus, "success" | "degraded" | "review_required">, outcome?: Record<string, unknown>, executionId?: string) {
    const now = new Date().toISOString();
    const task = await this.store.workflowTasks.findOne(
      { id: taskId, status: "running", ...(executionId ? { executionId } : {}) },
      { projection: { stages: 1 } },
    );
    if (!task) return;
    const unresolvedStages = Object.entries(task.stages || {})
      .filter(([, stage]) => stage.status === "running")
      .map(([stageName]) => stageName);
    const effectiveStatus = status === "success" && unresolvedStages.length > 0 ? "degraded" : status;
    const normalizedOutcome = {
      ...(outcome || {}),
      ...(unresolvedStages.length > 0
        ? { unresolvedStages, stageFinalization: "degraded_missing_terminal_event" }
        : {}),
    };
    const terminalStageStatus: WorkflowStageStatus = effectiveStatus === "success" ? "success" : effectiveStatus;
    const terminalStageUpdates = Object.fromEntries(unresolvedStages.flatMap(stageName => [
      [`stages.${stageName}.status`, terminalStageStatus],
      [`stages.${stageName}.finishedAt`, now],
      [`stages.${stageName}.error`, {
        code: "STAGE_TERMINATED_WITHOUT_FINAL_EVENT",
        message: "The workflow ended before this stage emitted a verifiable terminal event.",
      }],
    ]));
    const result = await this.store.workflowTasks.updateOne(
      { id: taskId, status: "running", ...(executionId ? { executionId } : {}) },
      {
        $set: {
          status: effectiveStatus,
          outcome: normalizedOutcome,
          updatedAt: now,
          finishedAt: now,
          ...terminalStageUpdates,
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "", error: "" },
      },
    );
    if (result.modifiedCount > 0) {
      await this.recordEvent(taskId, "task_status", { status: effectiveStatus, outcome: normalizedOutcome });
    }
  }

  async fail(taskId: string, error: { code: string; message: string }, retryable: boolean, executionId?: string) {
    const task = await this.store.workflowTasks.findOne(
      { id: taskId },
      { projection: { attempt: 1, maxAttempts: 1, stages: 1 } },
    );
    const canRetry = retryable && (task?.attempt || 0) < (task?.maxAttempts || 3);
    const status: WorkflowTaskStatus = canRetry ? "retryable" : "failed";
    const now = new Date().toISOString();
    const runningStages = Object.entries(task?.stages || {})
      .filter(([, stage]) => stage.status === "running")
      .map(([stageName]) => stageName);
    const stageUpdates = Object.fromEntries(runningStages.flatMap(stageName => [
      [`stages.${stageName}.status`, "failed"],
      [`stages.${stageName}.finishedAt`, now],
      [`stages.${stageName}.error`, error],
    ]));
    const result = await this.store.workflowTasks.updateOne(
      {
        id: taskId,
        status: { $nin: Array.from(TERMINAL_STATUSES) },
        ...(executionId ? { executionId } : {}),
      },
      {
        $set: {
          status,
          error: { ...error, retryable: canRetry },
          updatedAt: now,
          ...(canRetry ? {} : { finishedAt: now }),
          ...stageUpdates,
        },
        $unset: { leaseUntil: "", leaseOwner: "", executionId: "" },
      },
    );
    if (result.modifiedCount > 0) {
      for (const stage of runningStages) {
        await this.recordEvent(taskId, "task_stage", { stage, status: "failed", error });
      }
      await this.recordEvent(taskId, "task_status", { status, error: { ...error, retryable: canRetry } });
    }
  }

  async cancel(taskId: string, executionId?: string) {
    const now = new Date().toISOString();
    const result = await this.store.workflowTasks.updateOne(
      {
        id: taskId,
        status: { $nin: Array.from(TERMINAL_STATUSES) },
        ...(executionId ? { executionId } : {}),
      },
      { $set: { status: "cancelled", updatedAt: now, finishedAt: now }, $unset: { leaseUntil: "", leaseOwner: "", executionId: "", awaitingInputUntil: "" } },
    );
    if (result.modifiedCount > 0) {
      const task = await this.store.workflowTasks.findOne({ id: taskId }, { projection: { stages: 1 } });
      const runningStages = Object.entries(task?.stages || {})
        .filter(([, stage]) => stage.status === "running")
        .map(([stageName]) => stageName);
      if (runningStages.length > 0) {
        const error = { code: "WORKFLOW_CANCELLED", message: "The workflow was cancelled." };
        const stageUpdates = Object.fromEntries(runningStages.flatMap(stageName => [
          [`stages.${stageName}.status`, "cancelled"],
          [`stages.${stageName}.finishedAt`, now],
          [`stages.${stageName}.error`, error],
        ]));
        await this.store.workflowTasks.updateOne({ id: taskId, status: "cancelled" }, { $set: stageUpdates });
        for (const stage of runningStages) {
          await this.recordEvent(taskId, "task_stage", { stage, status: "cancelled", error });
        }
      }
      await this.recordEvent(taskId, "task_status", { status: "cancelled" });
    }
  }

  async retry(taskId: string, userId: string) {
    const task = await this.getOwned(taskId, userId);
    if (!["retryable", "failed", "review_required", "cancelled"].includes(task.status)) {
      throw new ConflictException(`Task cannot be retried from status ${task.status}.`);
    }
    const now = new Date().toISOString();
    await this.store.workflowTasks.updateOne(
      { id: taskId, userId },
      { $set: { status: "retryable", updatedAt: now }, $unset: { leaseUntil: "", leaseOwner: "", executionId: "", awaitingInputUntil: "", finishedAt: "" } },
    );
    await this.recordEvent(taskId, "task_status", { status: "retryable", requestedByUser: true });
    return this.getOwned(taskId, userId);
  }

  async listEvents(taskId: string, afterSeq = 0) {
    return this.store.workflowTaskEvents.find({ taskId, seq: { $gt: afterSeq } }).sort({ seq: 1 }).limit(500).toArray();
  }

  async saveCheckpoint(
    taskId: string,
    executionId: string,
    executionAttempt: number,
    path: string,
    content: string,
  ) {
    if (!path.trim()) throw new ConflictException("Checkpoint path is required.");
    if (!(await this.isExecutionWritable(taskId, executionId))) return false;
    const now = new Date().toISOString();
    try {
      const result = await this.store.workflowTaskCheckpoints.updateOne(
        {
          taskId,
          path,
          $or: [
            { executionAttempt: { $lte: executionAttempt } },
            { executionAttempt: { $exists: false } },
          ],
        },
        {
          $set: {
            content,
            contentHash: this.hash(content),
            executionId,
            executionAttempt,
            updatedAt: now,
          },
          $setOnInsert: {
            id: `checkpoint_${crypto.randomUUID().replace(/-/g, "")}`,
            taskId,
            path,
            createdAt: now,
          },
          $inc: { revision: 1 },
        },
        { upsert: true },
      );
      if (result.modifiedCount > 0 || result.upsertedCount > 0) {
        await this.recordEvent(taskId, "task_checkpoint", {
          path,
          contentHash: this.hash(content),
          byteLength: Buffer.byteLength(content, "utf8"),
          executionAttempt,
        });
        return true;
      }
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
    }
    return false;
  }

  async listCheckpoints(taskId: string) {
    return this.store.workflowTaskCheckpoints.find({ taskId }).sort({ path: 1 }).toArray();
  }

  private async expireAwaitingInput(now: Date) {
    const expired = await this.store.workflowTasks
      .find({ status: "awaiting_input", awaitingInputUntil: { $lte: now } }, { projection: { id: 1 } })
      .toArray();
    if (expired.length === 0) return;
    const finishedAt = now.toISOString();
    await this.store.workflowTasks.updateMany(
      { id: { $in: expired.map(task => task.id) }, status: "awaiting_input", awaitingInputUntil: { $lte: now } },
      {
        $set: {
          status: "review_required",
          finishedAt,
          updatedAt: finishedAt,
          error: {
            code: "AWAITING_INPUT_TIMEOUT",
            message: "Terminology confirmation timed out; a lawyer must review or explicitly retry the task.",
            retryable: false,
          },
        },
        $unset: { awaitingInputUntil: "" },
      },
    );
    await Promise.all(expired.map(task => this.recordEvent(task.id, "task_status", {
      status: "review_required",
      error: { code: "AWAITING_INPUT_TIMEOUT" },
    })));
  }

  async recordEvent(taskId: string, type: string, data: Record<string, unknown>) {
    const serialized = JSON.stringify(data || {});
    const safeData = Buffer.byteLength(serialized, "utf8") <= MAX_PERSISTED_EVENT_BYTES
      ? data
      : { truncated: true, byteLength: Buffer.byteLength(serialized, "utf8") };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const latest = await this.store.workflowTaskEvents.find({ taskId }).sort({ seq: -1 }).limit(1).next();
      const seq = (latest?.seq || 0) + 1;
      try {
        await this.store.workflowTaskEvents.insertOne({
          id: `task_event_${crypto.randomUUID().replace(/-/g, "")}`,
          taskId,
          seq,
          type,
          data: safeData,
          createdAt: new Date().toISOString(),
        });
        return;
      } catch (error: any) {
        if (error?.code !== 11000 || attempt === 4) throw error;
      }
    }
  }

  private hash(value: string) {
    return crypto.createHash("sha256").update(value).digest("hex");
  }
}
