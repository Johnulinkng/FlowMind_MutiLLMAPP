import type {
  AdminDashboard,
  DailyUsagePoint,
  FeatureMixItem,
  ModelMixItem,
  ProviderMixItem,
  RecentUsageItem,
  UserDashboard,
  UserInspector,
  UserLeaderboardItem
} from "@flowmind/contracts";

import type { LlmModel } from "@flowmind/contracts";
import type { StoredCase, StoredDocument, StoredUser, UsageLogRecord } from "../storage/store.service";


export function buildUserDashboard(input: {
  user: StoredUser;
  logs: UsageLogRecord[];
  models: LlmModel[];
  days: number;
}): UserDashboard {
  const scopedLogs = filterLogsByDays(input.logs, input.days).filter((log) => log.userId === input.user.id);

  return {
    user: sanitizeUser(input.user),
    summary: summarizeLogs(scopedLogs),
    daily: buildDailySeries(scopedLogs, input.days),
    modelMix: buildModelMix(scopedLogs, input.models),
    featureMix: buildFeatureMix(scopedLogs),
    recent: buildRecent(scopedLogs, [input.user], input.models, 12)
  };
}

export function buildAdminDashboard(input: {
  users: StoredUser[];
  logs: UsageLogRecord[];
  models: LlmModel[];
  days: number;
}): AdminDashboard {
  const scopedLogs = filterLogsByDays(input.logs, input.days);
  const summary = summarizeLogs(scopedLogs);

  return {
    summary: {
      ...summary,
      userCount: input.users.length,
      activeUsers: new Set(scopedLogs.map((log) => log.userId)).size
    },
    daily: buildDailySeries(scopedLogs, input.days),
    modelMix: buildModelMix(scopedLogs, input.models),
    providerMix: buildProviderMix(scopedLogs),
    featureMix: buildFeatureMix(scopedLogs),
    userLeaderboard: buildUserLeaderboard(input.users, scopedLogs),
    recent: buildRecent(scopedLogs, input.users, input.models, 18)
  };
}

export function buildUserInspector(input: {
  user: StoredUser;
  logs: UsageLogRecord[];
  models: LlmModel[];
  days: number;
}): UserInspector {
  const scopedLogs = filterLogsByDays(input.logs, input.days).filter((log) => log.userId === input.user.id);

  return {
    user: sanitizeUser(input.user),
    summary: summarizeLogs(scopedLogs),
    daily: buildDailySeries(scopedLogs, input.days),
    modelMix: buildModelMix(scopedLogs, input.models),
    providerMix: buildProviderMix(scopedLogs),
    recent: buildRecent(scopedLogs, [input.user], input.models, 10)
  };
}

function summarizeLogs(logs: UsageLogRecord[]) {
  const requestCount = logs.length;
  const successCount = logs.filter((log) => log.success).length;
  const totalTokens = sumBy(logs, "totalTokens");
  const promptTokens = sumBy(logs, "promptTokens");
  const completionTokens = sumBy(logs, "completionTokens");
  const searchCount = logs.filter((log) => log.useWebSearch).length;
  const imageCount = logs.filter((log) => log.hasImage).length;
  const responseCost = logs.reduce((sum, log) => sum + Number(log.responseCost || 0), 0);
  const durationTotal = sumBy(logs, "durationMs");
  const lastSeen = logs.map((log) => log.createdAt).sort().at(-1) || null;

  return {
    requestCount,
    successCount,
    failureCount: requestCount - successCount,
    successRate: requestCount ? round((successCount / requestCount) * 100, 1) : 0,
    totalTokens,
    promptTokens,
    completionTokens,
    searchCount,
    imageCount,
    responseCost: round(responseCost, 6),
    averageDurationMs: requestCount ? Math.round(durationTotal / requestCount) : 0,
    lastSeen
  };
}

function buildDailySeries(logs: UsageLogRecord[], days: number): DailyUsagePoint[] {
  const totalDays = Math.max(1, days);
  const today = new Date();
  const series: DailyUsagePoint[] = [];

  for (let offset = totalDays - 1; offset >= 0; offset -= 1) {
    const day = new Date(today);
    day.setHours(0, 0, 0, 0);
    day.setDate(today.getDate() - offset);
    const key = formatDayKey(day);

    series.push({
      day: key,
      label: `${day.getMonth() + 1}/${day.getDate()}`,
      requestCount: 0,
      totalTokens: 0,
      responseCost: 0
    });
  }

  const map = new Map(series.map((item) => [item.day, item]));
  for (const log of logs) {
    const key = formatDayKey(log.createdAt);
    const item = map.get(key);
    if (!item) {
      continue;
    }

    item.requestCount += 1;
    item.totalTokens += Number(log.totalTokens || 0);
    item.responseCost = round(item.responseCost + Number(log.responseCost || 0), 6);
  }

  return series;
}

function buildModelMix(logs: UsageLogRecord[], models: LlmModel[]): ModelMixItem[] {
  const modelMap = new Map(models.map((model) => [model.id, model]));
  const grouped = new Map<string, Omit<ModelMixItem, "successRate">>();

  for (const log of logs) {
    const item = grouped.get(log.modelId) || {
      modelId: log.modelId,
      label: modelMap.get(log.modelId)?.label || log.modelId,
      provider: modelMap.get(log.modelId)?.provider || log.provider || "Unknown",
      count: 0,
      successCount: 0,
      totalTokens: 0,
      responseCost: 0
    };

    item.count += 1;
    item.successCount += log.success ? 1 : 0;
    item.totalTokens += Number(log.totalTokens || 0);
    item.responseCost += Number(log.responseCost || 0);
    grouped.set(log.modelId, item);
  }

  return [...grouped.values()]
    .map((item) => ({
      ...item,
      responseCost: round(item.responseCost, 6),
      successRate: item.count ? round((item.successCount / item.count) * 100, 1) : 0
    }))
    .sort((left, right) => right.count - left.count);
}

function buildProviderMix(logs: UsageLogRecord[]): ProviderMixItem[] {
  const grouped = new Map<string, ProviderMixItem>();

  for (const log of logs) {
    const key = log.provider || "Unknown";
    const item = grouped.get(key) || {
      provider: key,
      count: 0,
      totalTokens: 0,
      responseCost: 0
    };

    item.count += 1;
    item.totalTokens += Number(log.totalTokens || 0);
    item.responseCost += Number(log.responseCost || 0);
    grouped.set(key, item);
  }

  return [...grouped.values()]
    .map((item) => ({
      ...item,
      responseCost: round(item.responseCost, 6)
    }))
    .sort((left, right) => right.count - left.count);
}

function buildFeatureMix(logs: UsageLogRecord[]): FeatureMixItem[] {
  const imageCount = logs.filter((log) => log.hasImage).length;
  const searchCount = logs.filter((log) => log.useWebSearch).length;
  const plainCount = logs.filter((log) => !log.hasImage && !log.useWebSearch).length;

  return [
    { label: "Text", value: plainCount },
    { label: "Image", value: imageCount },
    { label: "Search", value: searchCount }
  ].filter((item) => item.value > 0);
}

function buildUserLeaderboard(users: StoredUser[], logs: UsageLogRecord[]): UserLeaderboardItem[] {
  const userMap = new Map(users.map((user) => [user.id, user]));
  const grouped = new Map<string, UserLeaderboardItem>();

  for (const log of logs) {
    const item = grouped.get(log.userId) || {
      userId: log.userId,
      requestCount: 0,
      successCount: 0,
      totalTokens: 0,
      responseCost: 0,
      durationTotal: 0,
      lastSeen: null,
      displayName: log.userId,
      role: "user",
      identifier: "",
      successRate: 0,
      averageDurationMs: 0
    };

    item.requestCount += 1;
    item.successCount += log.success ? 1 : 0;
    item.totalTokens += Number(log.totalTokens || 0);
    item.responseCost += Number(log.responseCost || 0);
    item.durationTotal += Number(log.durationMs || 0);
    item.lastSeen = !item.lastSeen || item.lastSeen < log.createdAt ? log.createdAt : item.lastSeen;
    grouped.set(log.userId, item);
  }

  return [...grouped.values()]
    .map((item) => {
      const user = userMap.get(item.userId);
      return {
        ...item,
        displayName: user?.displayName || item.userId,
        role: user?.role || "user",
        identifier: user?.email || user?.phone || "",
        successRate: item.requestCount ? round((item.successCount / item.requestCount) * 100, 1) : 0,
        averageDurationMs: item.requestCount ? Math.round(item.durationTotal / item.requestCount) : 0,
        responseCost: round(item.responseCost, 6)
      };
    })
    .sort((left, right) => right.requestCount - left.requestCount);
}

function buildRecent(
  logs: UsageLogRecord[],
  users: StoredUser[],
  models: LlmModel[],
  limit: number
): RecentUsageItem[] {
  const userMap = new Map(users.map((user) => [user.id, user]));
  const modelMap = new Map(models.map((model) => [model.id, model]));

  return [...logs]
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
    .slice(0, limit)
    .map((log) => ({
      id: log.id,
      createdAt: log.createdAt,
      success: log.success,
      promptPreview: truncateText(log.promptPreview, 180),
      totalTokens: Number(log.totalTokens || 0),
      responseCost: round(Number(log.responseCost || 0), 6),
      durationMs: Number(log.durationMs || 0),
      useWebSearch: Boolean(log.useWebSearch),
      hasImage: Boolean(log.hasImage),
      userId: log.userId,
      userName: userMap.get(log.userId)?.displayName || log.userLabel || log.userId,
      identifier: userMap.get(log.userId)?.email || userMap.get(log.userId)?.phone || "",
      modelId: log.modelId,
      modelLabel: modelMap.get(log.modelId)?.label || log.modelId,
      provider: modelMap.get(log.modelId)?.provider || log.provider || "Unknown",
      error: log.error || ""
    }));
}

function filterLogsByDays(logs: UsageLogRecord[], days: number) {
  const normalize = (items: UsageLogRecord[]) => items.map(normalizeUsageForAnalytics);
  if (!days || days <= 0) {
    return normalize(logs);
  }

  const threshold = new Date();
  threshold.setHours(0, 0, 0, 0);
  threshold.setDate(threshold.getDate() - (days - 1));
  const floor = threshold.getTime();

  return normalize(logs.filter((log) => {
    const value = new Date(log.createdAt || 0).getTime();
    return Number.isFinite(value) && value >= floor;
  }));
}

/**
 * The FlowMind orchestrator row measures the durable response envelope and
 * request latency. It is not a provider bill: the envelope can contain Base64
 * artifacts, while actual translation/provider calls are recorded separately.
 * Keep the row for operational request counts and duration, but never include
 * its historical token estimates or derived response cost in billing views.
 */
function normalizeUsageForAnalytics(log: UsageLogRecord): UsageLogRecord {
  if (log.modelId !== "agent-orchestrator" || log.provider !== "flowmind") {
    return log;
  }

  return {
    ...log,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    responseCost: 0,
  };
}

function sanitizeUser(user: StoredUser) {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email || "",
    phone: user.phone || "",
    role: user.role,
    orgId: user.orgId,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null
  };
}

function sumBy(items: UsageLogRecord[], key: keyof UsageLogRecord) {
  return items.reduce((sum, item) => sum + Number(item[key] || 0), 0);
}

function round(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(Number(value || 0) * factor) / factor;
}

function truncateText(value: string, maxLength: number) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

function formatDayKey(value: string | Date) {
  const date = value instanceof Date ? new Date(value) : new Date(value || 0);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin overview types
// ─────────────────────────────────────────────────────────────────────────────

export interface HourlyPoint {
  hour: number;   // 0-23
  label: string;  // "00:00" etc.
  requestCount: number;
  totalTokens: number;
}

export interface AdminDocItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  type: string;
  parseStatus: string;
  uploadedAt: string;
  lawyerId: string;
  caseId: string;
}

export interface AdminUserItem {
  id: string;
  displayName: string;
  email: string;
  phone: string;
  role: string;
  orgId: string;
  createdAt: string;
  lastLoginAt: string | null;
  requestCount: number;
  totalTokens: number;
  responseCost: number;
  lastSeen: string | null;
}

export interface AdminOverview {
  summary: {
    userCount: number;
    activeUsers: number;
    requestCount: number;
    successCount: number;
    failureCount: number;
    successRate: number;
    totalTokens: number;
    promptTokens: number;
    completionTokens: number;
    responseCost: number;
    averageDurationMs: number;
    searchCount: number;
    imageCount: number;
    docCount: number;
    caseCount: number;
    sessionCount: number;
    lastSeen: string | null;
    // Average tokens per minute across the period
    avgTpm: number;
  };
  daily: DailyUsagePoint[];
  hourly: HourlyPoint[];
  modelMix: ModelMixItem[];
  providerMix: ProviderMixItem[];
  featureMix: FeatureMixItem[];
  userLeaderboard: UserLeaderboardItem[];
  recent: RecentUsageItem[];
  recentDocs: AdminDocItem[];
  recentUsers: AdminUserItem[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Hourly distribution
// This function is intentionally isolated so we can swap its data source from
// real-time usage_logs aggregation to a pre-aggregated hourly_stats collection
// without touching call sites.
// ─────────────────────────────────────────────────────────────────────────────
export function buildHourlyDistribution(logs: UsageLogRecord[]): HourlyPoint[] {
  const buckets: HourlyPoint[] = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: `${String(h).padStart(2, "0")}:00`,
    requestCount: 0,
    totalTokens: 0
  }));

  for (const log of logs) {
    const date = new Date(log.createdAt || 0);
    if (Number.isNaN(date.getTime())) continue;
    const h = date.getHours();
    const bucket = buckets[h];
    if (!bucket) continue;
    bucket.requestCount += 1;
    bucket.totalTokens += Number(log.totalTokens || 0);
  }


  return buckets;
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin overview builder
// ─────────────────────────────────────────────────────────────────────────────
export function buildAdminOverview(input: {
  users: StoredUser[];
  logs: UsageLogRecord[];
  models: LlmModel[];
  days: number;
  docCount: number;
  caseCount: number;
  sessionCount: number;
  recentDocs: StoredDocument[];
}): AdminOverview {
  const scopedLogs = filterLogsByDays(input.logs, input.days);
  const summary = summarizeLogs(scopedLogs);

  // Compute avg TPM: total tokens / total minutes of wall-clock duration
  const totalDurationMin = scopedLogs.reduce((sum, l) => sum + Number(l.durationMs || 0), 0) / 60000;
  const avgTpm = totalDurationMin > 0 ? Math.round(summary.totalTokens / totalDurationMin) : 0;

  const recentUsers = [...input.users]
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, 10);

  // Build per-user aggregation map for leaderboard enrichment
  const logsByUser = new Map<string, UsageLogRecord[]>();
  for (const log of scopedLogs) {
    const arr = logsByUser.get(log.userId) || [];
    arr.push(log);
    logsByUser.set(log.userId, arr);
  }

  const recentUserItems: AdminUserItem[] = recentUsers.map((u) => {
    const uLogs = logsByUser.get(u.id) || [];
    return {
      id: u.id,
      displayName: u.displayName,
      email: u.email || "",
      phone: u.phone || "",
      role: u.role,
      orgId: u.orgId,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
      requestCount: uLogs.length,
      totalTokens: uLogs.reduce((s, l) => s + Number(l.totalTokens || 0), 0),
      responseCost: round(uLogs.reduce((s, l) => s + Number(l.responseCost || 0), 0), 6),
      lastSeen: uLogs.map((l) => l.createdAt).sort().at(-1) || null
    };
  });

  const recentDocItems: AdminDocItem[] = [...input.recentDocs]
    .sort((a, b) => (b.uploadedAt || "").localeCompare(a.uploadedAt || ""))
    .slice(0, 30)
    .map((d) => ({
      id: d.id,
      filename: d.filename,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      type: d.type || "",
      parseStatus: d.parseStatus || "pending",
      uploadedAt: d.uploadedAt,
      lawyerId: d.lawyerId,
      caseId: d.caseId
    }));

  return {
    summary: {
      ...summary,
      userCount: input.users.length,
      activeUsers: new Set(scopedLogs.map((l) => l.userId)).size,
      docCount: input.docCount,
      caseCount: input.caseCount,
      sessionCount: input.sessionCount,
      avgTpm
    },
    daily: buildDailySeries(scopedLogs, input.days),
    hourly: buildHourlyDistribution(scopedLogs),
    modelMix: buildModelMix(scopedLogs, input.models),
    providerMix: buildProviderMix(scopedLogs),
    featureMix: buildFeatureMix(scopedLogs),
    userLeaderboard: buildUserLeaderboard(input.users, scopedLogs),
    recent: buildRecent(scopedLogs, input.users, input.models, 20),
    recentDocs: recentDocItems,
    recentUsers: recentUserItems
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin user list (full, sorted newest-first)
// ─────────────────────────────────────────────────────────────────────────────
export function buildAdminUserList(input: {
  users: StoredUser[];
  logs: UsageLogRecord[];
  query?: string;
  page: number;
  limit: number;
}): { users: AdminUserItem[]; total: number; page: number } {
  const q = (input.query || "").toLowerCase().trim();
  const logsByUser = new Map<string, { count: number; tokens: number; cost: number; lastSeen: string | null }>();
  for (const log of input.logs) {
    const prev = logsByUser.get(log.userId) || { count: 0, tokens: 0, cost: 0, lastSeen: null };
    prev.count += 1;
    prev.tokens += Number(log.totalTokens || 0);
    prev.cost += Number(log.responseCost || 0);
    if (!prev.lastSeen || prev.lastSeen < log.createdAt) prev.lastSeen = log.createdAt;
    logsByUser.set(log.userId, prev);
  }

  let filtered = [...input.users].sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  if (q) {
    filtered = filtered.filter(
      (u) =>
        u.displayName?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.phone?.includes(q)
    );
  }

  const total = filtered.length;
  const page = Math.max(1, input.page);
  const limit = Math.max(1, Math.min(100, input.limit));
  const offset = (page - 1) * limit;
  const paged = filtered.slice(offset, offset + limit);

  const users: AdminUserItem[] = paged.map((u) => {
    const stats = logsByUser.get(u.id) || { count: 0, tokens: 0, cost: 0, lastSeen: null };
    return {
      id: u.id,
      displayName: u.displayName,
      email: u.email || "",
      phone: u.phone || "",
      role: u.role,
      orgId: u.orgId,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
      requestCount: stats.count,
      totalTokens: stats.tokens,
      responseCost: round(stats.cost, 6),
      lastSeen: stats.lastSeen
    };
  });

  return { users, total, page };
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin file list (sorted newest-first, paginated)
// ─────────────────────────────────────────────────────────────────────────────
export function buildAdminFileList(input: {
  docs: StoredDocument[];
  page: number;
  limit: number;
}): { files: AdminDocItem[]; total: number; page: number } {
  const sorted = [...input.docs].sort((a, b) =>
    (b.uploadedAt || "").localeCompare(a.uploadedAt || "")
  );

  const total = sorted.length;
  const page = Math.max(1, input.page);
  const limit = Math.max(1, Math.min(200, input.limit));
  const offset = (page - 1) * limit;

  const files: AdminDocItem[] = sorted.slice(offset, offset + limit).map((d) => ({
    id: d.id,
    filename: d.filename,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    type: d.type || "",
    parseStatus: d.parseStatus || "pending",
    uploadedAt: d.uploadedAt,
    lawyerId: d.lawyerId,
    caseId: d.caseId
  }));

  return { files, total, page };
}
