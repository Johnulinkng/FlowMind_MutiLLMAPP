import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { MongoClient, type Collection } from "mongodb";
import * as crypto from "node:crypto";
import type { TranslationSourceExtractionAudit } from "@flowmind/contracts";

import { env } from "../../common/env";

export interface StoredUser {
  id: string;
  email?: string;
  phone?: string;
  username?: string;
  displayName: string;
  role: "admin" | "lawyer" | "user" | "viewer";
  orgId: string;
  passwordSalt?: string;
  passwordHash?: string;
  createdAt: string;
  updatedAt?: string;
  phoneVerifiedAt?: string;
  lastLoginAt: string | null;
  lastLoginMethod?: "sms" | "password";
  hasPassword?: boolean;
}

export interface StoredSmsCode {
  id: string;
  phone: string;
  codeHash: string;
  scene: "login" | "register" | "reset";
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
  attempts: number;
  bizId?: string;
}

export interface UsageLogRecord {
  id: string;
  userId: string;
  userLabel: string;
  modelId: string;
  provider: string;
  createdAt: string;
  success: boolean;
  durationMs: number;
  useWebSearch: boolean;
  hasImage: boolean;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  responseCost: number;
  promptPreview: string;
  error: string;
  workflowTaskId?: string;
  workflowExecutionId?: string;
}

export interface StoredCase {
  id: string;
  orgId: string;
  lawyerId: string;
  title: string;
  titleSource?: "placeholder" | "generated" | "user";
  patentNo?: string;
  applicant?: string;
  inventor?: string;
  patentAgency?: string;
  patentAgent?: string;
  filingDate?: string;
  oaIssueDate?: string;
  replyDeadline?: string;
  examiner?: string;
  examType?: string;
  techField?: string;
  summary?: string;
  status: "draft" | "active" | "open" | "closed" | "archived";
  workflowStatus?: "oa_pending" | "translation_review" | "draft_review" | "authorized";
  deadlineAt?: string;  // OA reply deadline (ISO 8601) — used for sidebar countdown
  createdAt: string;
  updatedAt: string;
}

export interface StoredSession {
  id: string;
  caseId?: string;
  lawyerId: string;
  threadId: string; // The AgentBus threadId
  title: string;
  titleSource?: "placeholder" | "generated" | "user";
  createdAt: string;
  updatedAt: string;
  workflowContext?: {
    activeIntent?: string;
    lastIntent?: string;
    canvasIntent?: string;
    artifactTitles?: string[];
    updatedAt: string;
  };
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  createdAt: string;
  metadata?: {
    processingEvents?: any[];
    toolEvents?: any[];
    isCancelled?: boolean;
    canvasContext?: Record<string, unknown>;
    workflowTaskId?: string;
    workflowExecutionId?: string;
    canvasPayloadId?: string;
  };
  threadId?: string;
}

export interface StoredActiveStream {
  userId: string;
  slotIndex: number;
  threadId: string;
  updatedAt: Date;
}

export type WorkflowTaskStatus =
  | "queued"
  | "running"
  | "awaiting_input"
  | "retryable"
  | "success"
  | "degraded"
  | "failed"
  | "review_required"
  | "cancelled";

export type WorkflowStageStatus =
  | "pending"
  | "running"
  | "success"
  | "degraded"
  | "failed"
  | "review_required"
  | "cancelled";

export interface StoredWorkflowTaskStage {
  status: WorkflowStageStatus;
  attempt: number;
  startedAt?: string;
  heartbeatAt?: string;
  finishedAt?: string;
  detail?: Record<string, unknown>;
  error?: { code: string; message: string };
}

export interface StoredWorkflowTask {
  id: string;
  idempotencyKey: string;
  queryHash: string;
  orgId: string;
  userId: string;
  query: string;
  caseId?: string;
  sessionId?: string;
  threadId: string;
  intent?: string;
  targetLanguage?: string;
  status: WorkflowTaskStatus;
  currentStage?: string;
  stages: Record<string, StoredWorkflowTaskStage>;
  attempt: number;
  maxAttempts: number;
  leaseUntil?: Date;
  leaseOwner?: string;
  executionId?: string;
  awaitingInputUntil?: Date;
  userMessagePersistedAt?: string;
  terminologyPreflight?: {
    status: WorkflowStageStatus;
    candidates: Array<Record<string, unknown>>;
    confirmedAt?: string;
  };
  outcome?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
  audit: {
    taskVersion: string;
    promptVersion?: string;
    modelVersion?: string;
    modelVersions?: Record<string, string>;
    fileHashes?: Array<{ docId: string; rawHash?: string; contentHash?: string }>;
    permission?: {
      orgId: string;
      userId: string;
      caseId?: string;
      documentIds: string[];
    };
    thirdPartyProcessing?: Array<{
      provider: string;
      transport: string;
      documentIds: string[];
      retentionPolicy: "not_verified" | "provider_configured";
    }>;
  };
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface StoredWorkflowTaskEvent {
  id: string;
  taskId: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface StoredWorkflowTaskCheckpoint {
  id: string;
  taskId: string;
  path: string;
  content: string;
  contentHash: string;
  executionId: string;
  executionAttempt: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredUserPreference {
  id: string;
  lawyerId: string;
  preferences: string; // Extracted long-term memory summary
  lastUpdated: string;
}

export interface StoredDocument {
  id: string;
  caseId: string;
  workspaceCaseId?: string; // Optional filing link; keeps legacy storage:// URIs stable.
  lawyerId: string; 
  parentDocId?: string;  // Phase M2: Tree schema for document chaining (OA -> Patent)
  chainRole?: "root" | "node" | "leaf";  // Structural indicator
  type?: "patent_app" | "oa_notice" | "oa_reply" | "translation" | string;
  parseStatusByMode?: {
    default?: "pending" | "processing" | "completed" | "failed";
    exact?: "pending" | "processing" | "completed" | "failed";
  };
  parseErrorByMode?: {
    default?: string;
    exact?: string;
  };
  parseStatus?: "pending" | "processing" | "completed" | "failed";
  parseError?: string;
  deepRequestedAt?: string;
  ragStatus?: "indexed" | "pending" | "not_indexed";
  contentHash?: string; // Byte-level identity shared by logical case records.
  catalogStatus?: "pending" | "processing" | "completed" | "failed";
  catalogError?: string;
  catalogUpdatedAt?: string;
  caseNumber?: string;
  replyDeadline?: string;
  extractedMeta?: StoredDocumentExtractedMeta;
  reviewStatus?: "pending" | "approved" | "rejected";
  filename: string;
  mimeType: string;
  storagePath: string; // Local path or OSS key
  registryId?: string; // Links back to the canonical physical file in fileRegistry
  processingStage?: "catalog_queued" | "catalog_extracting" | "text_extracting" | "indexing" | "completed" | "failed";
  processingProgress?: {
    label: string;
    percent: number;
    current?: number;
    total?: number;
  };
  parseVersionByMode?: {
    exact?: string;
  };
  extractionAuditByMode?: {
    exact?: TranslationSourceExtractionAudit;
  };
  autoArchiveStatus?: "pending" | "processing" | "linked" | "unfiled" | "failed";
  autoArchiveReason?: string;
  autoArchiveRequestedAt?: string;
  sizeBytes: number;
  uploadedAt: string;
  geminiFileUri?: string;
  geminiFileUploadedAt?: number;
}

export interface StoredCaseArtifact {
  id: string;
  caseId: string;
  sessionId: string;
  messageId: string;
  artifactId: string;
  title: string;
  summary?: string;
  kind: string;
  canvasIntent: string;
  indexVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredArchiveImport {
  id: string;
  caseId: string;
  lawyerId: string;
  filename: string;
  archiveType: "zip" | "rar";
  archivePath: string;
  status: "password_required" | "extracting" | "completed" | "failed";
  entries: Array<{ filename: string; sizeBytes: number; encrypted: boolean; supported: boolean }>;
  createdAt: string;
  updatedAt: string;
  expiresAt: Date;
  error?: string;
  autoArchive?: boolean;
}

export interface StoredCanvasPayload {
  id: string;
  sessionId: string;
  messageId: string;
  files: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ExtractedCaseField {
  value: string;
  evidence: string;
  verified: boolean;
  reviewed?: boolean;
}

export interface ExtractedWorkflowSignal {
  value: "oa_pending" | "translation_review" | "authorization_complete" | "none";
  evidence: string;
  verified: boolean;
}

export interface ExtractedCitedReference {
  label: string;
  publicationNumber: string;
  relatedClaims: string[];
  notes?: string;
}

export interface StoredDocumentExtractedMeta {
  schemaVersion: 1;
  sourceScope: "catalog" | "full";
  documentKind: string;
  category: string;
  summary: string;
  keyContent: string[];
  caseFields: Partial<Record<
    "caseNumber" | "caseTitle" | "applicant" | "inventor" | "patentAgency" | "patentAgent" | "filingDate" | "oaIssueDate" | "replyDeadline" | "examiner" | "examinationRound",
    ExtractedCaseField
  >>;
  additionalFields: Array<{ label: string; value: string }>;
  citedReferences?: ExtractedCitedReference[];
  workflowSignal?: ExtractedWorkflowSignal;
  confidence?: number;
  notes: string;
  needsReview: boolean;
  extractedAt: string;
}

export interface StoredDocumentTextChunk {
  id: string;
  docId: string;
  parseMode: "catalog" | "default" | "exact";
  chunkIndex: number;
  text: string;
  updatedAt: string;
}

export interface StoredOAOpinion {
  id: string;
  documentId: string;
  opinionType: "novelty" | "inventive_step" | "clarity" | "formal" | string;
  claimNo: string;
  coreIssue: string;
}

export interface StoredTranslation {
  id: string;
  documentId: string;
  srcLang: string;
  tgtLang: string;
  sections: Array<{ id: string; source: string; target: string; status?: string }>;
  version: number;
}

export interface StoredTerm {
  id: string;
  orgId: string;
  userId?: string;
  zh: string;
  en: string;
  ja?: string;
  ko?: string;
  terms?: {
    zh?: string;
    en?: string;
    ja?: string;
    ko?: string;
  };
  domain: string;
  source: "system" | "import" | "manual" | "translation" | "source_preflight";
  sourceLanguage?: "zh" | "en" | "ja" | "ko";
  targetLanguage?: "zh" | "en" | "ja" | "ko";
  projectId?: string;
  patentFamilyId?: string;
  confidence?: number;
  confirmationLevel?: "unreviewed" | "suggested" | "confirmed" | "rejected";
  version?: number;
  status?: "active" | "quarantined";
  isPreferred?: boolean;
  conflictGroupId?: string;
  revisionHistory?: Array<{
    version: number;
    terms: { zh?: string; en?: string; ja?: string; ko?: string };
    changedAt: string;
    changedBy: string;
  }>;
  governanceMigration?: {
    version: string;
    decision: "preserved" | "confirmed_by_user_action" | "suggested_unverified";
    reason: string;
    migratedAt: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface StoredFileRegistry {
  raw_hash: string;
  content_hash?: string;
  lawyer_id?: string;
  doc_id: string;
  gemini_uri?: string;
  gemini_uri_expires_at?: string;

  rag_status: "indexed" | "pending" | "not_indexed";
  rag_namespace: string;
  storage_path?: string; // Canonical physical location of the cached file
  original_filename?: string;
}

@Injectable()
export class StoreService implements OnModuleInit, OnModuleDestroy {
  readonly mode = "mongodb" as const;

  private client!: MongoClient;
  public users!: Collection<StoredUser>;
  public smsCodes!: Collection<StoredSmsCode>;
  public usageLogs!: Collection<UsageLogRecord>;
  public cases!: Collection<StoredCase>;
  public sessions!: Collection<StoredSession>;
  public messages!: Collection<StoredMessage>;
  public canvasPayloads!: Collection<StoredCanvasPayload>;
  public caseArtifacts!: Collection<StoredCaseArtifact>;
  public archiveImports!: Collection<StoredArchiveImport>;
  public userPreferences!: Collection<StoredUserPreference>;
  public documents!: Collection<StoredDocument>;
  public documentTextChunks!: Collection<StoredDocumentTextChunk>;
  public oaOpinions!: Collection<StoredOAOpinion>;
  public translations!: Collection<StoredTranslation>;
  public terms!: Collection<StoredTerm>;
  public fileRegistry!: Collection<StoredFileRegistry>;
  public activeStreams!: Collection<StoredActiveStream>;
  public workflowTasks!: Collection<StoredWorkflowTask>;
  public workflowTaskEvents!: Collection<StoredWorkflowTaskEvent>;
  public workflowTaskCheckpoints!: Collection<StoredWorkflowTaskCheckpoint>;

  async onModuleInit() {
    this.client = new MongoClient(env.MONGODB_URI, {
      connectTimeoutMS: 15000,
      serverSelectionTimeoutMS: 15000,
      socketTimeoutMS: 15000
    });

    await this.client.connect();

    const db = this.client.db(env.MONGODB_DB_NAME);
    this.users = db.collection<StoredUser>("users");
    this.smsCodes = db.collection<StoredSmsCode>("auth_sms_codes");
    this.usageLogs = db.collection<UsageLogRecord>("usage_logs");
    this.cases = db.collection<StoredCase>("cases");
    this.sessions = db.collection<StoredSession>("sessions");
    this.messages = db.collection<StoredMessage>("messages");
    this.canvasPayloads = db.collection<StoredCanvasPayload>("canvas_payloads");
    this.caseArtifacts = db.collection<StoredCaseArtifact>("case_artifacts");
    this.archiveImports = db.collection<StoredArchiveImport>("archive_imports");
    this.userPreferences = db.collection<StoredUserPreference>("user_preferences");
    this.documents = db.collection<StoredDocument>("documents");
    this.documentTextChunks = db.collection<StoredDocumentTextChunk>("document_text_chunks");
    this.oaOpinions = db.collection<StoredOAOpinion>("oa_opinions");
    this.translations = db.collection<StoredTranslation>("translations");
    this.terms = db.collection<StoredTerm>("terms");
    this.fileRegistry = db.collection<StoredFileRegistry>("file_registry");
    this.activeStreams = db.collection<StoredActiveStream>("active_streams");
    this.workflowTasks = db.collection<StoredWorkflowTask>("workflow_tasks");
    this.workflowTaskEvents = db.collection<StoredWorkflowTaskEvent>("workflow_task_events");
    this.workflowTaskCheckpoints = db.collection<StoredWorkflowTaskCheckpoint>("workflow_task_checkpoints");

    // Older builds stored this TTL field as an ISO string, which MongoDB cannot
    // expire. Those rows cannot represent a live task after this process starts.
    await this.activeStreams.deleteMany({ updatedAt: { $type: "string" } } as any);

    await this.normalizeLegacyUserIdentifiers();
    await Promise.all([
      this.users.createIndex({ id: 1 }, { unique: true }),
      this.smsCodes.createIndex({ id: 1 }, { unique: true }),
      this.smsCodes.createIndex({ phone: 1, scene: 1, createdAt: -1 }),
      this.smsCodes.createIndex({ expiresAt: 1 }),
      this.usageLogs.createIndex({ id: 1 }, { unique: true }),
      this.usageLogs.createIndex({ userId: 1, createdAt: -1 }),
      this.usageLogs.createIndex({ createdAt: -1 }),
      this.usageLogs.createIndex(
        { workflowTaskId: 1 },
        { unique: true, partialFilterExpression: { workflowTaskId: { $type: "string" } } },
      ),

      this.cases.createIndex({ id: 1 }, { unique: true }),
      this.cases.createIndex({ orgId: 1, lawyerId: 1 }),
      this.cases.createIndex({ orgId: 1, lawyerId: 1, workflowStatus: 1, updatedAt: -1 }),

      this.sessions.createIndex({ id: 1 }, { unique: true }),
      this.sessions.createIndex({ caseId: 1 }),
      this.sessions.createIndex({ threadId: 1 }, { unique: true }),

      this.messages.createIndex({ id: 1 }, { unique: true }),
      this.messages.createIndex({ sessionId: 1, createdAt: 1 }),
      this.messages.createIndex(
        { "metadata.workflowTaskId": 1, role: 1 },
        { unique: true, partialFilterExpression: { "metadata.workflowTaskId": { $type: "string" } } },
      ),

      this.canvasPayloads.createIndex({ id: 1 }, { unique: true }),
      this.canvasPayloads.createIndex({ messageId: 1 }, { unique: true }),
      this.canvasPayloads.createIndex({ sessionId: 1, updatedAt: -1 }),

      this.caseArtifacts.createIndex({ id: 1 }, { unique: true }),
      this.caseArtifacts.createIndex({ caseId: 1, createdAt: -1 }),
      this.caseArtifacts.createIndex({ messageId: 1, artifactId: 1 }, { unique: true }),

      this.archiveImports.createIndex({ id: 1 }, { unique: true }),
      this.archiveImports.createIndex({ lawyerId: 1, createdAt: -1 }),
      this.archiveImports.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),

      this.userPreferences.createIndex({ id: 1 }, { unique: true }),
      this.userPreferences.createIndex({ lawyerId: 1 }, { unique: true }),

      this.documents.createIndex({ id: 1 }, { unique: true }),
      this.documents.createIndex({ caseId: 1, uploadedAt: -1 }),
      this.documents.createIndex({ lawyerId: 1, workspaceCaseId: 1, uploadedAt: -1 }),
      this.documents.createIndex({ lawyerId: 1, contentHash: 1, uploadedAt: -1 }),
      this.documents.createIndex({ caseId: 1, caseNumber: 1 }),
      this.documents.createIndex({ caseId: 1, replyDeadline: 1 }),

      this.documentTextChunks.createIndex({ id: 1 }, { unique: true }),
      this.documentTextChunks.createIndex({ docId: 1, parseMode: 1, chunkIndex: 1 }, { unique: true }),

      this.oaOpinions.createIndex({ id: 1 }, { unique: true }),
      this.oaOpinions.createIndex({ documentId: 1 }),

      this.translations.createIndex({ id: 1 }, { unique: true }),
      this.translations.createIndex({ documentId: 1, version: -1 }),

      this.terms.createIndex({ id: 1 }, { unique: true }),
      this.terms.createIndex({ orgId: 1, userId: 1, zh: 1, en: 1 }),
      this.terms.createIndex({ orgId: 1, userId: 1, "terms.zh": 1, "terms.en": 1, "terms.ja": 1, "terms.ko": 1 }),
      this.terms.createIndex({ orgId: 1, userId: 1, projectId: 1, patentFamilyId: 1, domain: 1, status: 1 }),
      this.terms.createIndex({ orgId: 1, userId: 1, conflictGroupId: 1, isPreferred: 1 }),

      this.fileRegistry.createIndex({ raw_hash: 1 }, { unique: true }),
      this.fileRegistry.createIndex({ doc_id: 1 }),
      this.fileRegistry.createIndex({ lawyer_id: 1, content_hash: 1 }),

      this.activeStreams.createIndex({ userId: 1, slotIndex: 1 }, { unique: true }),
      this.activeStreams.createIndex({ threadId: 1 }, { unique: true }),
      this.activeStreams.createIndex({ updatedAt: 1 }, { expireAfterSeconds: 90 }),

      this.workflowTasks.createIndex({ id: 1 }, { unique: true }),
      this.workflowTasks.createIndex({ userId: 1, idempotencyKey: 1 }, { unique: true }),
      this.workflowTasks.createIndex({ userId: 1, sessionId: 1, updatedAt: -1 }),
      this.workflowTasks.createIndex({ status: 1, leaseUntil: 1, updatedAt: 1 }),
      this.workflowTaskEvents.createIndex({ id: 1 }, { unique: true }),
      this.workflowTaskEvents.createIndex({ taskId: 1, seq: 1 }, { unique: true }),
      this.workflowTaskEvents.createIndex({ taskId: 1, createdAt: 1 }),
      this.workflowTaskCheckpoints.createIndex({ id: 1 }, { unique: true }),
      this.workflowTaskCheckpoints.createIndex({ taskId: 1, path: 1 }, { unique: true }),
      this.workflowTaskCheckpoints.createIndex({ taskId: 1, updatedAt: -1 })
    ]);

    await Promise.all([
      this.ensureOptionalUniqueIndex({
        name: "email_1",
        key: { email: 1 },
        partialFilterExpression: { email: { $type: "string" } }
      }),
      this.ensureOptionalUniqueIndex({
        name: "phone_1",
        key: { phone: 1 },
        partialFilterExpression: { phone: { $type: "string" } }
      }),
      this.ensureOptionalUniqueIndex({
        name: "username_1",
        key: { username: 1 },
        partialFilterExpression: { username: { $type: "string" } }
      })
    ]);
  }

  async onModuleDestroy() {
    await this.client?.close();
  }

  async listUsers() {
    return this.users.find({}).sort({ createdAt: 1 }).toArray();
  }

  async findUserById(id: string) {
    return this.users.findOne({ id });
  }

  async findUserByPhone(phone: string) {
    return this.users.findOne({ phone });
  }

  async findUserByUsername(username: string) {
    return this.users.findOne({ username: username.toLowerCase() });
  }

  async findUserByIdentifier(identifier: { email: string | null; phone: string | null }) {
    if (identifier.email) {
      return this.users.findOne({ email: identifier.email });
    }

    if (identifier.phone) {
      return this.users.findOne({ phone: identifier.phone });
    }

    return null;
  }

  async createUser(user: StoredUser) {
    const document = this.normalizeUserDocument(user);
    await this.users.insertOne(document);
    return document;
  }

  async updateUser(id: string, patch: Partial<StoredUser>) {
    const update = this.buildUserPatch(patch);
    if (Object.keys(update).length > 0) {
      await this.users.updateOne({ id }, update as any);
    }

    return this.users.findOne({ id });
  }

  async createSmsCode(record: StoredSmsCode) {
    await this.smsCodes.insertOne(record);
    return record;
  }

  async findLatestSmsCode(phone: string, scene: StoredSmsCode["scene"]) {
    return this.smsCodes.findOne(
      { phone, scene, usedAt: null },
      { sort: { createdAt: -1 } }
    );
  }

  async findRecentSmsCodeForRateLimit(phone: string, scene: StoredSmsCode["scene"]) {
    const sixtySecondsAgo = new Date(Date.now() - 60 * 1000).toISOString();
    return this.smsCodes.findOne(
      { phone, scene, createdAt: { $gte: sixtySecondsAgo } },
      { sort: { createdAt: -1 } }
    );
  }

  async markSmsCodeUsed(id: string, usedAt: string) {
    await this.smsCodes.updateOne({ id }, { $set: { usedAt } });
    return this.smsCodes.findOne({ id });
  }

  async incrementSmsCodeAttempts(id: string) {
    await this.smsCodes.updateOne({ id }, { $inc: { attempts: 1 } });
    return this.smsCodes.findOne({ id });
  }

  async appendUsage(log: UsageLogRecord) {
    await this.usageLogs.insertOne(log);
    return log;
  }

  async listUsageLogs({
    userId = null,
    from = null,
    limit = 0
  }: {
    userId?: string | null;
    from?: string | null;
    limit?: number;
  } = {}) {
    const query: Record<string, unknown> = {};

    if (userId) {
      query.userId = userId;
    }

    if (from) {
      query.createdAt = { $gte: from };
    }

    let cursor = this.usageLogs.find(query).sort({ createdAt: -1 });
    if (limit > 0) {
      cursor = cursor.limit(limit);
    }

    return cursor.toArray();
  }

  private async normalizeLegacyUserIdentifiers() {
    await Promise.all([
      this.users.updateMany(
        { $or: [{ email: null }, { email: "" }, { email: { $exists: false } }] } as any,
        {
          $unset: { email: "" }
        }
      ),
      this.users.updateMany(
        { $or: [{ phone: null }, { phone: "" }, { phone: { $exists: false } }] } as any,
        {
          $unset: { phone: "" }
        }
      )
    ]);
  }

  private async ensureOptionalUniqueIndex(input: {
    name: string;
    key: Record<string, 1>;
    partialFilterExpression: Record<string, unknown>;
  }) {
    const existingIndexes = await this.users.indexes();
    const existing = existingIndexes.find((index) => index.name === input.name);
    const shouldRebuild =
      !existing ||
      existing.unique !== true ||
      existing.sparse === true ||
      JSON.stringify(existing.key ?? {}) !== JSON.stringify(input.key) ||
      JSON.stringify(existing.partialFilterExpression ?? null) !==
      JSON.stringify(input.partialFilterExpression);

    if (!shouldRebuild) {
      return;
    }

    if (existing) {
      await this.users.dropIndex(input.name);
    }

    await this.users.createIndex(input.key, {
      name: input.name,
      unique: true,
      partialFilterExpression: input.partialFilterExpression
    });
  }

  private normalizeUserDocument(user: StoredUser) {
    const document = { ...user };

    if (!document.email) {
      delete document.email;
    }

    if (!document.phone) {
      delete document.phone;
    }

    return document;
  }

  private buildUserPatch(patch: Partial<StoredUser>) {
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, "" | 1 | true> = {};

    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }

      if ((key === "email" || key === "phone") && !value) {
        $unset[key] = "";
        continue;
      }

      $set[key] = value;
    }

    return {
      ...(Object.keys($set).length > 0 ? { $set } : {}),
      ...(Object.keys($unset).length > 0 ? { $unset } : {})
    };
  }
}
