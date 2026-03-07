function buildUserDashboard({ user, logs, models, days }) {
  const scopedLogs = filterLogsByDays(logs, days).filter((log) => log.userId === user.id);
  return {
    user: sanitizeForUsage(user),
    summary: summarizeLogs(scopedLogs),
    daily: buildDailySeries(scopedLogs, days),
    modelMix: buildModelMix(scopedLogs, models),
    featureMix: buildFeatureMix(scopedLogs),
    recent: buildRecent(scopedLogs, [user], models, 12)
  };
}

function buildAdminDashboard({ users, logs, models, days }) {
  const scopedLogs = filterLogsByDays(logs, days);
  return {
    summary: {
      ...summarizeLogs(scopedLogs),
      userCount: users.length,
      activeUsers: new Set(scopedLogs.map((log) => log.userId)).size
    },
    daily: buildDailySeries(scopedLogs, days),
    modelMix: buildModelMix(scopedLogs, models),
    providerMix: buildProviderMix(scopedLogs),
    featureMix: buildFeatureMix(scopedLogs),
    userLeaderboard: buildUserLeaderboard(users, scopedLogs),
    recent: buildRecent(scopedLogs, users, models, 18)
  };
}

function buildUserInspector({ user, logs, models, days }) {
  const scopedLogs = filterLogsByDays(logs, days).filter((log) => log.userId === user.id);
  return {
    user: sanitizeForUsage(user),
    summary: summarizeLogs(scopedLogs),
    daily: buildDailySeries(scopedLogs, days),
    modelMix: buildModelMix(scopedLogs, models),
    providerMix: buildProviderMix(scopedLogs),
    recent: buildRecent(scopedLogs, [user], models, 10)
  };
}

function summarizeLogs(logs) {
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

function buildDailySeries(logs, days) {
  const totalDays = Math.max(1, days);
  const today = new Date();
  const series = [];

  for (let offset = totalDays - 1; offset >= 0; offset -= 1) {
    const day = new Date(today);
    day.setHours(0, 0, 0, 0);
    day.setDate(today.getDate() - offset);
    const key = formatLocalDayKey(day);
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
    const key = formatLocalDayKey(log.createdAt);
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

function buildModelMix(logs, models) {
  const modelMap = new Map(models.map((model) => [model.id, model]));
  const grouped = new Map();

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

function buildProviderMix(logs) {
  const grouped = new Map();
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

function buildFeatureMix(logs) {
  const imageCount = logs.filter((log) => log.hasImage).length;
  const searchCount = logs.filter((log) => log.useWebSearch).length;
  const plainCount = logs.filter((log) => !log.hasImage && !log.useWebSearch).length;

  return [
    { label: "纯文本", value: plainCount },
    { label: "图片输入", value: imageCount },
    { label: "联网搜索", value: searchCount }
  ].filter((item) => item.value > 0);
}

function buildUserLeaderboard(users, logs) {
  const userMap = new Map(users.map((user) => [user.id, user]));
  const grouped = new Map();

  for (const log of logs) {
    const item = grouped.get(log.userId) || {
      userId: log.userId,
      requestCount: 0,
      successCount: 0,
      totalTokens: 0,
      responseCost: 0,
      durationTotal: 0,
      lastSeen: null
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

function buildRecent(logs, users, models, limit) {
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

function filterLogsByDays(logs, days) {
  if (!days || days <= 0) {
    return [...logs];
  }

  const threshold = new Date();
  threshold.setHours(0, 0, 0, 0);
  threshold.setDate(threshold.getDate() - (days - 1));
  const floor = threshold.getTime();

  return logs.filter((log) => {
    const value = new Date(log.createdAt || 0).getTime();
    return Number.isFinite(value) && value >= floor;
  });
}

function sanitizeForUsage(user) {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email || "",
    phone: user.phone || "",
    role: user.role,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null
  };
}

function sumBy(items, key) {
  return items.reduce((sum, item) => sum + Number(item[key] || 0), 0);
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(Number(value || 0) * factor) / factor;
}

function truncateText(value, maxLength) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

function formatLocalDayKey(value) {
  const date = value instanceof Date ? new Date(value) : new Date(value || 0);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

module.exports = {
  buildAdminDashboard,
  buildUserDashboard,
  buildUserInspector
};
