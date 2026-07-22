export type ServiceState = "healthy" | "degraded" | "offline" | "unknown";
export type UserRole = "admin" | "lawyer" | "user" | "viewer";

export interface AppMeta {
  name: string;
  stage: string;
  frontendApp: string;
  backendApp: string;
  deploymentTarget: string;
  storageMode: "mongodb";
  allowRegistration: boolean;
  proxyBaseUrlConfigured: boolean;
}

export interface LlmModel {
  id: string;
  label: string;
  provider: string;
  description: string;
  supportsImage: boolean;
  supportsSearch: boolean;
}

export interface ModelHealthStatus {
  ok: boolean | null;
  label: string;
  error: string;
}

export interface ServiceHealth {
  name: string;
  state: ServiceState;
  detail: string;
}

export interface HealthSnapshot {
  ok: boolean;
  checkedAt: string;
  services: ServiceHealth[];
  modelStatuses: Record<string, ModelHealthStatus>;
}

export interface UserProfile {
  id: string;
  displayName: string;
  email: string;
  phone: string;
  role: UserRole;
  orgId: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface SessionPayload {
  user: UserProfile | null;
  storageMode: "mongodb";
}

export interface DashboardSummary {
  requestCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  searchCount: number;
  imageCount: number;
  responseCost: number;
  averageDurationMs: number;
  lastSeen: string | null;
  userCount?: number;
  activeUsers?: number;
}

export interface DailyUsagePoint {
  day: string;
  label: string;
  requestCount: number;
  totalTokens: number;
  responseCost: number;
}

export interface ModelMixItem {
  modelId: string;
  label: string;
  provider: string;
  count: number;
  successCount: number;
  totalTokens: number;
  responseCost: number;
  successRate: number;
}

export interface ProviderMixItem {
  provider: string;
  count: number;
  totalTokens: number;
  responseCost: number;
}

export interface FeatureMixItem {
  label: string;
  value: number;
}

export interface UserLeaderboardItem {
  userId: string;
  requestCount: number;
  successCount: number;
  totalTokens: number;
  responseCost: number;
  durationTotal: number;
  lastSeen: string | null;
  displayName: string;
  role: UserRole;
  identifier: string;
  successRate: number;
  averageDurationMs: number;
}

export interface RecentUsageItem {
  id: string;
  createdAt: string;
  success: boolean;
  promptPreview: string;
  totalTokens: number;
  responseCost: number;
  durationMs: number;
  useWebSearch: boolean;
  hasImage: boolean;
  userId: string;
  userName: string;
  identifier: string;
  modelId: string;
  modelLabel: string;
  provider: string;
  error: string;
}

export interface UserDashboard {
  user: UserProfile;
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  featureMix: FeatureMixItem[];
  recent: RecentUsageItem[];
}

export interface AdminDashboard {
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  providerMix: ProviderMixItem[];
  featureMix: FeatureMixItem[];
  userLeaderboard: UserLeaderboardItem[];
  recent: RecentUsageItem[];
}

export interface UserInspector {
  user: UserProfile;
  summary: DashboardSummary;
  daily: DailyUsagePoint[];
  modelMix: ModelMixItem[];
  providerMix: ProviderMixItem[];
  recent: RecentUsageItem[];
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  model: string;
  prompt: string;
  useWebSearch?: boolean;
  imageDataUrl?: string;
  imageDetail?: string;
}

export interface ChatResponse {
  ok: boolean;
  model?: string;
  provider?: string;
  durationMs: number;
  usage?: ChatUsage;
  responseCost: number;
  text?: string;
  raw?: unknown;
  error?: string;
}

export interface AgentCapability {
  id: string;
  label: string;
  outcome: string;
}

export interface AgentPlanStep {
  id: string;
  title: string;
  owner: "frontend" | "gateway" | "agent" | "shared";
  detail: string;
}

export interface AgentPlan {
  goal: string;
  summary: string;
  steps: AgentPlanStep[];
}

export type TranslationSegmentType = "heading" | "paragraph" | "list_item" | "table_row";

export interface TranslationSegment {
  id: string;
  order: number;
  type: TranslationSegmentType;
  source: string;
  pageNumber?: number;
  headingLevel?: number;
  listKind?: "ordered" | "unordered" | "chinese_ordered";
  tableRowIndex?: number;
}

export interface TranslationSegmentMeta {
  id: string;
  order: number;
  type: TranslationSegmentType;
  source?: string;
  pageNumber?: number;
  headingLevel?: number;
  listKind?: "ordered" | "unordered" | "chinese_ordered";
  tableRowIndex?: number;
}

export interface TranslationSegmentEvent {
  id: string;
  order: number;
  target: string;
  batchId: string;
}

export interface TranslationProgressEvent {
  done: number;
  total: number;
  percent: number;
}

export interface TranslationSourceExtractionFailure {
  inputId: string;
  reason: string;
}

export interface TranslationSourceExtractionAudit {
  version: 1;
  docId: string;
  filename: string;
  parseMode: "exact";
  strategy: string;
  status: "passed" | "failed";
  inputObjectCount: number;
  eligibleInputCount: number;
  /** Unique OCR input chains actually started after policy filtering and hash de-duplication. */
  ocrRequestCount?: number;
  /** Total source bytes submitted to those unique OCR input chains before any provider-side encoding. */
  ocrInputBytes?: number;
  /** Eligible objects that reused an already-started OCR result for identical content. */
  deduplicatedInputCount?: number;
  completedInputIds: string[];
  textDetectedInputIds: string[];
  skippedByPolicyInputIds: string[];
  failedInputIds: string[];
  failures: TranslationSourceExtractionFailure[];
  circuitBreakerOpened: boolean;
  primaryStatus?: number;
  fallbackStatus?: number;
  retryable?: boolean;
  sourceCharacterCount: number;
  checkedAt: string;
}

export interface TranslationReconciliationReport {
  version: 1;
  status: "passed" | "failed" | "cancelled";
  phase?: "source_extraction" | "translation";
  sourceSegmentCountKnown?: boolean;
  sourceSegmentCount: number;
  expectedOutputSegmentCount: number;
  plannedSegmentCount: number;
  outputSegmentCount: number;
  sourceSegmentIds: string[];
  expectedOutputSegmentIds: string[];
  outputSegmentIds: string[];
  duplicateSourceSegmentIds: string[];
  duplicateExpectedOutputSegmentIds: string[];
  skippedByScopeSegmentIds: string[];
  missingPlannedSegmentIds: string[];
  unexpectedPlannedSegmentIds: string[];
  duplicatePlannedSegmentIds: string[];
  missingOutputSegmentIds: string[];
  unexpectedOutputSegmentIds: string[];
  duplicateOutputSegmentIds: string[];
  sourceExtractionAudits?: TranslationSourceExtractionAudit[];
  unresolvedExtractionInputIds?: string[];
  skippedByExtractionPolicyInputIds?: string[];
  error?: string;
  checkedAt: string;
}
