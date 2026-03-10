const STORAGE_KEYS = {
  selectedModelId: "flowmind.selectedModelId",
  authMode: "flowmind.authMode",
  adminDays: "flowmind.adminDays"
};

const PALETTE = [
  "#8f4b2d",
  "#445648",
  "#3e5868",
  "#bf7b44",
  "#6d5f97",
  "#a54738"
];

const state = {
  appTitle: "FlowMind Multi-LLM Console",
  allowRegistration: true,
  models: [],
  healthByModel: {},
  currentUser: null,
  storageMode: "mongodb",
  selectedModelId: localStorage.getItem(STORAGE_KEYS.selectedModelId) || "",
  authMode: localStorage.getItem(STORAGE_KEYS.authMode) || "login",
  activeView: "workbench",
  personalDays: 14,
  adminDays: Number.parseInt(localStorage.getItem(STORAGE_KEYS.adminDays) || "30", 10),
  personalDashboard: null,
  adminDashboard: null,
  inspectorDashboard: null,
  selectedUserId: "",
  userSearch: "",
  imageDataUrl: "",
  imageName: "",
  searchPreferenceByModel: {},
  refreshTimer: null
};

let initialTranscriptMarkup = "";

const ui = {
  shell: document.getElementById("shell-root"),
  appTitle: document.getElementById("app-title"),
  healthDot: document.getElementById("health-dot"),
  healthText: document.getElementById("health-text"),
  identityRole: document.getElementById("identity-role"),
  identityName: document.getElementById("identity-name"),
  storageBadge: document.getElementById("storage-badge"),
  accountName: document.getElementById("account-name"),
  accountIdentifier: document.getElementById("account-identifier"),
  accountMeta: document.getElementById("account-meta"),
  logoutButton: document.getElementById("logout-button"),
  navPanel: document.getElementById("nav-panel"),
  filterPanel: document.getElementById("filter-panel"),
  filterSegments: [...document.querySelectorAll("[data-days]")],
  rangeCaption: document.getElementById("range-caption"),
  modelList: document.getElementById("model-list"),
  authView: document.getElementById("auth-view"),
  workspaceView: document.getElementById("workspace-view"),
  authTabLogin: document.getElementById("auth-tab-login"),
  authTabRegister: document.getElementById("auth-tab-register"),
  loginForm: document.getElementById("login-form"),
  registerForm: document.getElementById("register-form"),
  loginIdentifier: document.getElementById("login-identifier"),
  loginPassword: document.getElementById("login-password"),
  registerName: document.getElementById("register-name"),
  registerIdentifier: document.getElementById("register-identifier"),
  registerPassword: document.getElementById("register-password"),
  authFeedback: document.getElementById("auth-feedback"),
  tabWorkbench: document.getElementById("tab-workbench"),
  tabAdmin: document.getElementById("tab-admin"),
  workbenchView: document.getElementById("workbench-view"),
  adminView: document.getElementById("admin-view"),
  composer: document.getElementById("composer"),
  prompt: document.getElementById("prompt"),
  searchToggle: document.getElementById("search-toggle"),
  searchToggleShell: document.getElementById("search-toggle-shell"),
  imageInput: document.getElementById("image-input"),
  uploadZone: document.getElementById("upload-zone"),
  previewShell: document.getElementById("preview-shell"),
  removeImage: document.getElementById("remove-image"),
  imageDetail: document.getElementById("image-detail"),
  submitButton: document.getElementById("submit-button"),
  submitNote: document.getElementById("submit-note"),
  clearConversation: document.getElementById("clear-conversation"),
  selectedModelLabel: document.getElementById("selected-model-label"),
  selectedModelStatus: document.getElementById("selected-model-status"),
  selectedModelDescription: document.getElementById("selected-model-description"),
  selectedModelProvider: document.getElementById("selected-model-provider"),
  selectedModelCapabilities: document.getElementById("selected-model-capabilities"),
  personalCaption: document.getElementById("personal-caption"),
  personalSummary: document.getElementById("personal-summary"),
  personalTrend: document.getElementById("personal-trend"),
  personalTrendCaption: document.getElementById("personal-trend-caption"),
  personalModelRing: document.getElementById("personal-model-ring"),
  personalModelLegend: document.getElementById("personal-model-legend"),
  personalFeatureList: document.getElementById("personal-feature-list"),
  transcript: document.getElementById("transcript"),
  messageTemplate: document.getElementById("message-template"),
  refreshAdmin: document.getElementById("refresh-admin"),
  adminSummary: document.getElementById("admin-summary"),
  adminTrend: document.getElementById("admin-trend"),
  adminModelRing: document.getElementById("admin-model-ring"),
  adminModelLegend: document.getElementById("admin-model-legend"),
  adminProviderRing: document.getElementById("admin-provider-ring"),
  adminProviderLegend: document.getElementById("admin-provider-legend"),
  adminUsers: document.getElementById("admin-users"),
  userSearch: document.getElementById("user-search"),
  inspectorTitle: document.getElementById("inspector-title"),
  inspectorRole: document.getElementById("inspector-role"),
  inspectorSummary: document.getElementById("inspector-summary"),
  inspectorTrend: document.getElementById("inspector-trend"),
  inspectorModelRing: document.getElementById("inspector-model-ring"),
  inspectorModelLegend: document.getElementById("inspector-model-legend"),
  inspectorRecent: document.getElementById("inspector-recent"),
  adminRecent: document.getElementById("admin-recent"),
  promptPresetButtons: [...document.querySelectorAll(".preset-chip")]
};

boot();

async function boot() {
  initialTranscriptMarkup = ui.transcript.innerHTML;
  wireEvents();
  await refreshShell();
  scheduleRefresh();
  render();
  focusPrimaryField();
}

function wireEvents() {
  ui.authTabLogin.addEventListener("click", () => setAuthMode("login"));
  ui.authTabRegister.addEventListener("click", () => setAuthMode("register"));

  ui.loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await login({
      identifier: ui.loginIdentifier.value,
      password: ui.loginPassword.value
    });
  });

  ui.registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await register({
      displayName: ui.registerName.value,
      identifier: ui.registerIdentifier.value,
      password: ui.registerPassword.value
    });
  });

  ui.logoutButton.addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST" });
    state.currentUser = null;
    state.personalDashboard = null;
    state.adminDashboard = null;
    state.inspectorDashboard = null;
    state.activeView = "workbench";
    clearComposer();
    resetTranscript();
    render();
    focusPrimaryField();
  });

  ui.tabWorkbench.addEventListener("click", () => {
    state.activeView = "workbench";
    renderWorkspace();
  });

  ui.tabAdmin.addEventListener("click", async () => {
    state.activeView = "admin";
    await ensureAdminDashboard();
    renderWorkspace();
  });

  for (const button of ui.filterSegments) {
    button.addEventListener("click", async () => {
      const days = Number.parseInt(button.dataset.days || "30", 10);
      if (!Number.isFinite(days)) {
        return;
      }
      state.adminDays = days;
      localStorage.setItem(STORAGE_KEYS.adminDays, String(days));
      await ensureAdminDashboard(true);
      renderWorkspace();
    });
  }

  ui.refreshAdmin.addEventListener("click", async () => {
    ui.refreshAdmin.disabled = true;
    ui.refreshAdmin.textContent = "刷新中…";
    await ensureAdminDashboard(true);
    renderAdminView();
    ui.refreshAdmin.disabled = false;
    ui.refreshAdmin.textContent = "刷新数据";
  });

  ui.userSearch.addEventListener("input", () => {
    state.userSearch = ui.userSearch.value.trim().toLowerCase();
    renderAdminUsers();
  });

  ui.searchToggle.addEventListener("change", () => {
    const model = getSelectedModel();
    if (!model) {
      return;
    }
    state.searchPreferenceByModel[model.id] = ui.searchToggle.checked;
  });

  ui.clearConversation.addEventListener("click", () => {
    resetTranscript();
    clearComposer();
    focusPrimaryField();
  });

  ui.promptPresetButtons.forEach((button) => {
    button.addEventListener("click", () => {
      ui.prompt.value = button.dataset.prompt || "";
      ui.prompt.focus();
    });
  });

  ui.composer.addEventListener("submit", handleSubmit);

  ui.prompt.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      ui.composer.requestSubmit();
    }
  });

  ui.imageInput.addEventListener("change", handleImageSelect);
  ui.removeImage.addEventListener("click", clearImage);

  ["dragenter", "dragover"].forEach((eventName) => {
    ui.uploadZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      if (getSelectedModel()?.supportsImage) {
        ui.uploadZone.classList.add("dragover");
      }
    });
  });

  ["dragleave", "drop"].forEach((eventName) => {
    ui.uploadZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      ui.uploadZone.classList.remove("dragover");
    });
  });

  ui.uploadZone.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      readImage(file);
    }
  });
}

function scheduleRefresh() {
  if (state.refreshTimer) {
    window.clearInterval(state.refreshTimer);
  }

  state.refreshTimer = window.setInterval(async () => {
    const health = await api("/api/health");
    state.healthByModel = health.modelStatuses || {};
    renderHealth();

    if (state.currentUser) {
      await loadPersonalDashboard();
      if (state.currentUser.role === "admin" && state.activeView === "admin") {
        await ensureAdminDashboard(true);
      }
      renderWorkspace();
    }
  }, 45000);
}

async function refreshShell() {
  const [meta, models, health, session] = await Promise.all([
    api("/api/meta"),
    api("/api/models"),
    api("/api/health"),
    api("/api/session")
  ]);

  state.appTitle = meta.appTitle || state.appTitle;
  state.allowRegistration = meta.allowRegistration !== false;
  state.storageMode = meta.storageMode || "mongodb";
  state.models = models.models || [];
  state.healthByModel = health.modelStatuses || {};
  state.currentUser = session.user || null;

  if (!state.selectedModelId || !state.models.some((model) => model.id === state.selectedModelId)) {
    state.selectedModelId = state.models[0]?.id || "";
    persist(STORAGE_KEYS.selectedModelId, state.selectedModelId);
  }

  if (state.currentUser) {
    await loadPersonalDashboard();
    if (state.currentUser.role === "admin") {
      await ensureAdminDashboard();
    }
  } else {
    state.personalDashboard = null;
    state.adminDashboard = null;
    state.inspectorDashboard = null;
  }
}

async function login(payload) {
  setAuthFeedback("正在登录…");
  const response = await api("/api/auth/login", {
    method: "POST",
    body: payload
  });

  if (!response.ok) {
    setAuthFeedback(response.error || "登录失败");
    return;
  }

  clearAuthForms();
  setAuthFeedback("");
  resetTranscript();
  await refreshShell();
  render();
  focusPrimaryField();
}

async function register(payload) {
  setAuthFeedback("正在创建账号…");
  const response = await api("/api/auth/register", {
    method: "POST",
    body: payload
  });

  if (!response.ok) {
    setAuthFeedback(response.error || "注册失败");
    return;
  }

  await login({
    identifier: payload.identifier,
    password: payload.password
  });
}

async function loadPersonalDashboard() {
  const response = await api(`/api/me/dashboard?days=${state.personalDays}`);
  if (response.ok) {
    state.personalDashboard = response;
  }
}

async function ensureAdminDashboard(force = false) {
  if (state.currentUser?.role !== "admin") {
    state.adminDashboard = null;
    state.inspectorDashboard = null;
    return;
  }

  if (state.adminDashboard && !force) {
    if (!state.selectedUserId && state.adminDashboard.userLeaderboard?.[0]) {
      await selectUser(state.adminDashboard.userLeaderboard[0].userId);
    }
    return;
  }

  const response = await api(`/api/admin/dashboard?days=${state.adminDays}`);
  if (!response.ok) {
    return;
  }

  state.adminDashboard = response;
  const nextUserId = state.selectedUserId || response.userLeaderboard?.[0]?.userId || "";
  if (nextUserId) {
    await selectUser(nextUserId);
  } else {
    state.inspectorDashboard = null;
  }
}

async function selectUser(userId) {
  if (!userId) {
    state.selectedUserId = "";
    state.inspectorDashboard = null;
    return;
  }

  state.selectedUserId = userId;
  const response = await api(`/api/admin/users/${encodeURIComponent(userId)}?days=${state.adminDays}`);
  if (response.ok) {
    state.inspectorDashboard = response;
  }
}

function render() {
  document.title = state.appTitle;
  renderHealth();
  renderIdentity();
  renderAuthView();
  renderModelList();
  renderSelectedModelSummary();
  renderWorkspace();
}

function renderHealth() {
  const all = Object.values(state.healthByModel);
  const hasProblem = all.some((item) => item.ok === false);
  const hasHealthy = all.some((item) => item.ok === true);

  ui.healthDot.classList.remove("ok", "error");
  if (hasProblem) {
    ui.healthDot.classList.add("error");
    ui.healthText.textContent = "存在异常模型";
  } else if (hasHealthy) {
    ui.healthDot.classList.add("ok");
    ui.healthText.textContent = "网关已连接";
  } else {
    ui.healthText.textContent = "等待检测";
  }
}

function renderIdentity() {
  ui.storageBadge.textContent = state.storageMode;

  if (!state.currentUser) {
    ui.identityRole.textContent = "未登录";
    ui.identityName.textContent = "Visitor";
    ui.accountName.textContent = "未登录";
    ui.accountIdentifier.textContent = "登录后才能调用模型与查看统计。";
    ui.accountMeta.innerHTML = "";
    ui.logoutButton.classList.add("hidden");
    ui.navPanel.classList.add("hidden");
    ui.filterPanel.classList.add("hidden");
    return;
  }

  ui.identityRole.textContent = state.currentUser.role === "admin" ? "管理员" : "用户";
  ui.identityName.textContent = state.currentUser.displayName;
  ui.accountName.textContent = state.currentUser.displayName;
  ui.accountIdentifier.textContent =
    state.currentUser.email || state.currentUser.phone || state.currentUser.id;
  ui.accountMeta.innerHTML = `
    <div class="account-chip">角色: ${escapeHtml(ui.identityRole.textContent)}</div>
    <div class="account-chip">创建于: ${escapeHtml(formatDateTime(state.currentUser.createdAt))}</div>
    <div class="account-chip">最近登录: ${escapeHtml(formatDateTime(state.currentUser.lastLoginAt))}</div>
  `;
  ui.logoutButton.classList.remove("hidden");
  ui.navPanel.classList.remove("hidden");
}

function renderAuthView() {
  const loggedIn = Boolean(state.currentUser);
  ui.authView.classList.toggle("hidden", loggedIn);
  ui.workspaceView.classList.toggle("hidden", !loggedIn);
  ui.authTabRegister.classList.toggle("hidden", !state.allowRegistration);
  ui.shell.classList.toggle("workspace-mode", loggedIn);
  renderAuthMode();
}

function renderAuthMode() {
  const isLogin = state.authMode === "login" || !state.allowRegistration;
  ui.authTabLogin.classList.toggle("active", isLogin);
  ui.authTabRegister.classList.toggle("active", !isLogin);
  ui.loginForm.classList.toggle("hidden", !isLogin);
  ui.registerForm.classList.toggle("hidden", isLogin || !state.allowRegistration);
}

function renderWorkspace() {
  if (!state.currentUser) {
    return;
  }

  const isAdmin = state.currentUser.role === "admin";
  ui.tabAdmin.classList.toggle("hidden", !isAdmin);
  if (!isAdmin && state.activeView === "admin") {
    state.activeView = "workbench";
  }

  ui.tabWorkbench.classList.toggle("active", state.activeView === "workbench");
  ui.tabAdmin.classList.toggle("active", state.activeView === "admin");
  ui.workbenchView.classList.toggle("hidden", state.activeView !== "workbench");
  ui.adminView.classList.toggle("hidden", state.activeView !== "admin");
  ui.filterPanel.classList.toggle("hidden", !(isAdmin && state.activeView === "admin"));
  ui.rangeCaption.textContent = `最近 ${state.adminDays} 天`;
  for (const button of ui.filterSegments) {
    button.classList.toggle("active", Number.parseInt(button.dataset.days || "", 10) === state.adminDays);
  }

  renderPersonalView();
  renderAdminView();
}

function renderModelList() {
  ui.modelList.innerHTML = "";

  for (const model of state.models) {
    const health = state.healthByModel[model.id];
    const button = document.createElement("button");
    button.type = "button";
    button.className = `model-button ${state.selectedModelId === model.id ? "active" : ""}`;
    button.innerHTML = `
      <div class="panel-head">
        <strong>${escapeHtml(model.label)}</strong>
        <span class="tag ${health?.ok === true ? "tag-soft" : ""}">${escapeHtml(health?.label || "待检测")}</span>
      </div>
      <p class="muted">${escapeHtml(model.description)}</p>
      <div class="badge-row">
        <span class="tag">${escapeHtml(model.provider)}</span>
        <span class="tag">${escapeHtml(buildCapabilitiesLabel(model))}</span>
      </div>
    `;
    button.title = health?.error || "";
    button.addEventListener("click", () => {
      state.selectedModelId = model.id;
      persist(STORAGE_KEYS.selectedModelId, state.selectedModelId);
      if (!model.supportsSearch) {
        ui.searchToggle.checked = false;
      }
      if (!model.supportsImage) {
        clearImage();
      }
      renderModelList();
      renderComposerState();
    });
    ui.modelList.appendChild(button);
  }

  renderComposerState();
}

function renderComposerState() {
  const model = getSelectedModel();
  if (!model) {
    return;
  }

  const searchEnabled = getSearchPreferenceForModel(model);

  ui.searchToggle.disabled = !model.supportsSearch;
  ui.searchToggleShell.classList.toggle("disabled", !model.supportsSearch);
  ui.imageInput.disabled = !model.supportsImage;
  ui.imageDetail.disabled = !model.supportsImage;
  ui.searchToggle.checked = searchEnabled;

  if (!model.supportsSearch) {
    state.searchPreferenceByModel[model.id] = false;
  }
  if (!model.supportsImage) {
    clearImage();
  }

  ui.uploadZone.classList.toggle("disabled", !model.supportsImage);
  renderSelectedModelSummary();
}

function renderSelectedModelSummary() {
  const model = getSelectedModel();
  if (!model) {
    ui.selectedModelLabel.textContent = "-";
    ui.selectedModelStatus.textContent = "待检测";
    ui.selectedModelDescription.textContent = "选择一个模型以开始。";
    ui.selectedModelProvider.textContent = "-";
    ui.selectedModelCapabilities.textContent = "-";
    ui.selectedModelStatus.classList.remove("tag-soft");
    return;
  }

  const health = state.healthByModel[model.id];
  ui.selectedModelLabel.textContent = model.label;
  ui.selectedModelStatus.textContent = health?.label || "待检测";
  ui.selectedModelDescription.textContent = model.description;
  ui.selectedModelProvider.textContent = model.provider;
  ui.selectedModelCapabilities.textContent = buildCapabilitiesLabel(model);
  ui.selectedModelStatus.classList.toggle("tag-soft", health?.ok === true);
}

function renderPersonalView() {
  ui.personalCaption.textContent = `最近 ${state.personalDays} 天`;
  ui.personalTrendCaption.textContent = `按天聚合 · ${state.personalDays} 天窗口`;

  const summary = state.personalDashboard?.summary || {};
  renderMetricGrid(ui.personalSummary, [
    { label: "请求数", value: formatNumber(summary.requestCount || 0) },
    { label: "成功率", value: `${Number(summary.successRate || 0).toFixed(1)}%` },
    { label: "总 Token", value: formatNumber(summary.totalTokens || 0) },
    { label: "累计成本", value: formatCost(summary.responseCost || 0) }
  ]);

  renderTrend(ui.personalTrend, state.personalDashboard?.daily || [], {
    primaryKey: "requestCount",
    secondaryKey: "responseCost",
    primaryLabel: "请求",
    secondaryLabel: "成本"
  });

  renderRing(
    ui.personalModelRing,
    ui.personalModelLegend,
    state.personalDashboard?.modelMix || [],
    (item) => item.count,
    (item) => `${item.label} · ${formatNumber(item.count)} 次`
  );

  renderStackList(
    ui.personalFeatureList,
    state.personalDashboard?.featureMix || [],
    (item) => item.value,
    (item) => item.label,
    "还没有请求特征数据。"
  );
}

function renderAdminView() {
  if (state.currentUser?.role !== "admin" || !state.adminDashboard) {
    return;
  }

  const summary = state.adminDashboard.summary || {};
  renderMetricGrid(ui.adminSummary, [
    { label: "全站请求", value: formatNumber(summary.requestCount || 0) },
    { label: "注册用户", value: formatNumber(summary.userCount || 0) },
    { label: "活跃用户", value: formatNumber(summary.activeUsers || 0) },
    { label: "失败请求", value: formatNumber(summary.failureCount || 0) },
    { label: "总 Token", value: formatNumber(summary.totalTokens || 0) },
    { label: "累计成本", value: formatCost(summary.responseCost || 0) },
    { label: "成功率", value: `${Number(summary.successRate || 0).toFixed(1)}%` },
    { label: "平均耗时", value: `${formatNumber(summary.averageDurationMs || 0)} ms` },
    { label: "图片请求", value: formatNumber(summary.imageCount || 0) },
    { label: "联网请求", value: formatNumber(summary.searchCount || 0) }
  ]);

  renderTrend(ui.adminTrend, state.adminDashboard.daily || [], {
    primaryKey: "requestCount",
    secondaryKey: "totalTokens",
    primaryLabel: "请求",
    secondaryLabel: "Token"
  });

  renderRing(
    ui.adminModelRing,
    ui.adminModelLegend,
    state.adminDashboard.modelMix || [],
    (item) => item.count,
    (item) => `${item.label} · ${formatNumber(item.count)} 次`
  );

  renderRing(
    ui.adminProviderRing,
    ui.adminProviderLegend,
    state.adminDashboard.providerMix || [],
    (item) => item.count,
    (item) => `${item.provider} · ${formatNumber(item.count)} 次`
  );

  renderAdminUsers();
  renderRecentList(ui.adminRecent, state.adminDashboard.recent || [], "最近还没有请求。");
  renderInspector();
}

function renderAdminUsers() {
  const rows = (state.adminDashboard?.userLeaderboard || []).filter((item) => {
    if (!state.userSearch) {
      return true;
    }
    const haystack = `${item.displayName} ${item.identifier}`.toLowerCase();
    return haystack.includes(state.userSearch);
  });

  ui.adminUsers.innerHTML = "";
  if (rows.length === 0) {
    ui.adminUsers.innerHTML = `<tr><td colspan="6" class="empty-state">没有匹配的用户。</td></tr>`;
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.className = `user-row ${state.selectedUserId === row.userId ? "active" : ""}`;
    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(row.displayName)}</strong><br />
        <span class="muted">${escapeHtml(row.identifier || row.userId)}</span>
      </td>
      <td>${formatNumber(row.requestCount)}</td>
      <td>${formatNumber(row.totalTokens)}</td>
      <td>${escapeHtml(`${Number(row.successRate || 0).toFixed(1)}%`)}</td>
      <td>${escapeHtml(formatCost(row.responseCost || 0))}</td>
      <td>${escapeHtml(formatDateTime(row.lastSeen))}</td>
    `;
    tr.addEventListener("click", async () => {
      await selectUser(row.userId);
      renderAdminView();
    });
    ui.adminUsers.appendChild(tr);
  }
}

function renderInspector() {
  if (!state.inspectorDashboard) {
    ui.inspectorTitle.textContent = "选择一个用户查看详情";
    ui.inspectorRole.textContent = "-";
    ui.inspectorSummary.innerHTML = `<p class="empty-state">暂无用户详情。</p>`;
    ui.inspectorTrend.innerHTML = `<div class="chart-empty">暂无趋势数据</div>`;
    ui.inspectorModelLegend.innerHTML = `<p class="empty-state">暂无模型分布。</p>`;
    ui.inspectorRecent.innerHTML = `<p class="empty-state">暂无最近请求。</p>`;
    ui.inspectorModelRing.style.background = "";
    return;
  }

  const user = state.inspectorDashboard.user;
  const summary = state.inspectorDashboard.summary || {};

  ui.inspectorTitle.textContent = user.displayName;
  ui.inspectorRole.textContent = user.role === "admin" ? "管理员" : "用户";

  renderMetricGrid(ui.inspectorSummary, [
    { label: "请求数", value: formatNumber(summary.requestCount || 0) },
    { label: "成功率", value: `${Number(summary.successRate || 0).toFixed(1)}%` },
    { label: "总 Token", value: formatNumber(summary.totalTokens || 0) },
    { label: "累计成本", value: formatCost(summary.responseCost || 0) }
  ]);

  renderTrend(ui.inspectorTrend, state.inspectorDashboard.daily || [], {
    primaryKey: "requestCount",
    secondaryKey: "totalTokens",
    primaryLabel: "请求",
    secondaryLabel: "Token"
  });

  renderRing(
    ui.inspectorModelRing,
    ui.inspectorModelLegend,
    state.inspectorDashboard.modelMix || [],
    (item) => item.count,
    (item) => `${item.label} · ${formatNumber(item.count)} 次`
  );

  renderRecentList(ui.inspectorRecent, state.inspectorDashboard.recent || [], "这个时间窗口内还没有请求。");
}

async function handleSubmit(event) {
  event.preventDefault();
  if (!state.currentUser) {
    setAuthMode("login");
    render();
    return;
  }

  const model = getSelectedModel();
  const prompt = ui.prompt.value.trim();
  if (!prompt && !state.imageDataUrl) {
    ui.submitNote.textContent = "请至少输入文本或上传一张图片。";
    return;
  }

  setSubmitState(true, `正在调用 ${model.label}…`);
  appendMessage({
    role: "user",
    title: model.label,
    meta: buildRequestMeta(model),
    text: prompt || `上传了图片：${state.imageName || "未命名文件"}`,
    raw: {
      model: model.id,
      useWebSearch: ui.searchToggle.checked,
      hasImage: Boolean(state.imageDataUrl),
      imageName: state.imageName || ""
    }
  });

  try {
    const response = await api("/api/chat", {
      method: "POST",
      body: {
        model: model.id,
        prompt,
        useWebSearch: ui.searchToggle.checked,
        imageDataUrl: state.imageDataUrl,
        imageDetail: ui.imageDetail.value
      }
    });

    if (!response.ok) {
      appendMessage({
        role: "system",
        title: "调用失败",
        meta: "Gateway Error",
        text: response.error || "请求失败",
        raw: response.raw || response
      });
      ui.submitNote.textContent = response.error || "调用失败";
      return;
    }

    appendMessage({
      role: "assistant",
      title: `${response.model} / ${response.provider}`,
      meta: `${response.durationMs} ms / ${formatNumber(response.usage?.totalTokens || 0)} tok`,
      text: response.text || "模型调用成功，但当前没有可展示的纯文本内容。",
      raw: response.raw
    });

    ui.submitNote.textContent = `完成，用时 ${response.durationMs} ms`;
    ui.prompt.value = "";
    clearImage();
    await loadPersonalDashboard();
    if (state.currentUser.role === "admin" && state.activeView === "admin") {
      await ensureAdminDashboard(true);
    }
    renderWorkspace();
  } finally {
    setSubmitState(false);
  }
}

function appendMessage({ role, title, meta, text, raw }) {
  const node = ui.messageTemplate.content.firstElementChild.cloneNode(true);
  node.classList.add(role);
  node.querySelector(".message-role").textContent = mapRoleLabel(role);
  node.querySelector(".message-title").textContent = title;
  node.querySelector(".message-meta").textContent = meta || "";
  node.querySelector(".message-text").textContent = text;
  const rawBlock = node.querySelector(".raw-block");
  if (!raw || role === "user") {
    rawBlock.classList.add("hidden");
  } else {
    node.querySelector(".raw-json").textContent = JSON.stringify(raw, null, 2);
  }
  ui.transcript.appendChild(node);
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
}

function handleImageSelect(event) {
  const file = event.target.files?.[0];
  if (file) {
    readImage(file);
  }
}

function readImage(file) {
  const model = getSelectedModel();
  if (!model?.supportsImage) {
    ui.submitNote.textContent = `${model?.label || "当前模型"} 不支持图片输入。`;
    ui.imageInput.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    state.imageDataUrl = String(reader.result || "");
    state.imageName = file.name;
    renderPreview();
    ui.submitNote.textContent = `已载入图片：${file.name}`;
  };
  reader.readAsDataURL(file);
}

function renderPreview() {
  if (!state.imageDataUrl) {
    ui.previewShell.className = "preview-shell empty";
    ui.previewShell.textContent = "尚未选择图片";
    return;
  }

  ui.previewShell.className = "preview-shell";
  ui.previewShell.innerHTML = `<img src="${state.imageDataUrl}" alt="${escapeHtml(state.imageName || "preview")}" />`;
}

function clearImage() {
  state.imageDataUrl = "";
  state.imageName = "";
  ui.imageInput.value = "";
  renderPreview();
}

function clearComposer() {
  ui.prompt.value = "";
  const model = getSelectedModel();
  if (model) {
    ui.searchToggle.checked = getSearchPreferenceForModel(model);
  } else {
    ui.searchToggle.checked = false;
  }
  clearImage();
  ui.submitNote.textContent = "请求会按当前登录用户写入 MongoDB。";
}

function resetTranscript() {
  ui.transcript.innerHTML = initialTranscriptMarkup;
  ui.transcript.scrollTop = 0;
}

function clearAuthForms() {
  ui.loginPassword.value = "";
  ui.registerPassword.value = "";
  ui.registerIdentifier.value = "";
  ui.registerName.value = "";
}

function setSubmitState(isBusy, note) {
  ui.submitButton.disabled = isBusy;
  ui.submitButton.textContent = isBusy ? "发送中…" : "发送到网关";
  if (note) {
    ui.submitNote.textContent = note;
  }
}

function setAuthFeedback(text) {
  ui.authFeedback.textContent = text;
}

function setAuthMode(mode) {
  state.authMode = mode;
  persist(STORAGE_KEYS.authMode, state.authMode);
  renderAuthMode();
}

function focusPrimaryField() {
  if (state.currentUser) {
    ui.prompt.focus();
    return;
  }

  if (state.authMode === "login") {
    ui.loginIdentifier.focus();
  } else {
    ui.registerName.focus();
  }
}

function getSelectedModel() {
  return state.models.find((model) => model.id === state.selectedModelId) || state.models[0] || null;
}

function getSearchPreferenceForModel(model) {
  if (!model?.supportsSearch) {
    return false;
  }

  if (state.searchPreferenceByModel[model.id] === undefined) {
    state.searchPreferenceByModel[model.id] = true;
  }

  return Boolean(state.searchPreferenceByModel[model.id]);
}

function buildCapabilitiesLabel(model) {
  const parts = [];
  if (model.supportsImage) {
    parts.push("图像");
  }
  if (model.supportsSearch) {
    parts.push("搜索");
  }
  if (parts.length === 0) {
    parts.push("纯文本");
  }
  return parts.join(" / ");
}

function buildRequestMeta(model) {
  const parts = [model.provider];
  if (ui.searchToggle.checked) {
    parts.push("联网搜索");
  }
  if (state.imageDataUrl) {
    parts.push("图片输入");
  }
  return parts.join(" / ");
}

function renderMetricGrid(container, items) {
  container.innerHTML = "";
  for (const item of items) {
    const node = document.createElement("article");
    node.className = "metric-card";
    node.innerHTML = `
      <span class="field-label">${escapeHtml(item.label)}</span>
      <strong>${escapeHtml(item.value)}</strong>
    `;
    container.appendChild(node);
  }
}

function renderTrend(container, items, options) {
  if (!items.length || !items.some((item) => Number(item[options.primaryKey] || 0) > 0)) {
    container.innerHTML = `<div class="chart-empty">这个时间窗口内还没有趋势数据。</div>`;
    return;
  }

  const width = 760;
  const height = 240;
  const padding = { top: 18, right: 20, bottom: 28, left: 24 };
  const innerWidth = width - padding.left - padding.right;
  const innerHeight = height - padding.top - padding.bottom;
  const maxPrimary = Math.max(...items.map((item) => Number(item[options.primaryKey] || 0)), 1);
  const maxSecondary = Math.max(...items.map((item) => Number(item[options.secondaryKey] || 0)), 1);

  const pointsPrimary = items.map((item, index) => {
    const x = padding.left + (innerWidth / Math.max(items.length - 1, 1)) * index;
    const y =
      padding.top + innerHeight - (Number(item[options.primaryKey] || 0) / maxPrimary) * innerHeight;
    return { x, y };
  });

  const pointsSecondary = items.map((item, index) => {
    const x = padding.left + (innerWidth / Math.max(items.length - 1, 1)) * index;
    const y =
      padding.top + innerHeight - (Number(item[options.secondaryKey] || 0) / maxSecondary) * innerHeight;
    return { x, y };
  });

  const primaryPolyline = pointsPrimary.map((point) => `${point.x},${point.y}`).join(" ");
  const secondaryPolyline = pointsSecondary.map((point) => `${point.x},${point.y}`).join(" ");
  const areaPath = buildAreaPath(pointsPrimary, padding.top + innerHeight);

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="${container.id}-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(143,75,45,0.32)" />
          <stop offset="100%" stop-color="rgba(143,75,45,0.02)" />
        </linearGradient>
      </defs>
      ${items
        .map((_, index) => {
          const x = padding.left + (innerWidth / Math.max(items.length - 1, 1)) * index;
          return `<line x1="${x}" y1="${padding.top}" x2="${x}" y2="${padding.top + innerHeight}" stroke="rgba(74,55,38,0.08)" />`;
        })
        .join("")}
      <path d="${areaPath}" fill="url(#${container.id}-fill)"></path>
      <polyline fill="none" stroke="#8f4b2d" stroke-width="3" points="${primaryPolyline}"></polyline>
      <polyline fill="none" stroke="#445648" stroke-width="2" stroke-dasharray="6 7" points="${secondaryPolyline}"></polyline>
      ${pointsPrimary
        .map(
          (point, index) =>
            `<circle cx="${point.x}" cy="${point.y}" r="4" fill="#8f4b2d"><title>${escapeHtml(
              `${items[index].label} · ${options.primaryLabel}: ${items[index][options.primaryKey]}`
            )}</title></circle>`
        )
        .join("")}
      ${items
        .map((item, index) => {
          const point = pointsPrimary[index];
          return `<text x="${point.x}" y="${height - 8}" text-anchor="middle" font-size="12" fill="#6d5d4d">${escapeHtml(
            item.label
          )}</text>`;
        })
        .join("")}
    </svg>
  `;
}

function buildAreaPath(points, baseline) {
  if (points.length === 0) {
    return "";
  }

  const head = points[0];
  const tail = points[points.length - 1];
  const commands = [`M ${head.x} ${baseline}`, `L ${head.x} ${head.y}`];
  for (let index = 1; index < points.length; index += 1) {
    commands.push(`L ${points[index].x} ${points[index].y}`);
  }
  commands.push(`L ${tail.x} ${baseline}`, "Z");
  return commands.join(" ");
}

function renderRing(ringNode, legendNode, items, getValue, getLabel) {
  if (!items.length) {
    ringNode.style.background = "";
    legendNode.innerHTML = `<p class="empty-state">暂无可视化数据。</p>`;
    return;
  }

  const total = items.reduce((sum, item) => sum + Number(getValue(item) || 0), 0) || 1;
  let cursor = 0;
  const segments = items.map((item, index) => {
    const color = PALETTE[index % PALETTE.length];
    const value = Number(getValue(item) || 0);
    const next = cursor + (value / total) * 100;
    const segment = `${color} ${cursor}% ${next}%`;
    cursor = next;
    return segment;
  });

  ringNode.style.background = `
    radial-gradient(circle at center, rgba(255,251,246,0.92) 0 43%, transparent 43%),
    conic-gradient(${segments.join(", ")})
  `;

  legendNode.innerHTML = "";
  items.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "ring-item";
    row.innerHTML = `
      <div class="ring-item-head">
        <span><span class="swatch" style="background:${PALETTE[index % PALETTE.length]}"></span>${escapeHtml(
          getLabel(item)
        )}</span>
        <strong>${escapeHtml(formatNumber(getValue(item)))}</strong>
      </div>
      <span class="muted">${escapeHtml(
        item.responseCost !== undefined ? `成本 ${formatCost(item.responseCost)}` : ""
      )}</span>
    `;
    legendNode.appendChild(row);
  });
}

function renderStackList(container, items, getValue, getLabel, emptyText) {
  container.innerHTML = "";
  if (!items.length) {
    container.innerHTML = `<p class="empty-state">${escapeHtml(emptyText)}</p>`;
    return;
  }

  const max = Math.max(...items.map((item) => Number(getValue(item) || 0)), 1);
  for (const item of items) {
    const value = Number(getValue(item) || 0);
    const row = document.createElement("div");
    row.className = "stack-item";
    row.innerHTML = `
      <div class="stack-head">
        <span>${escapeHtml(getLabel(item))}</span>
        <span>${escapeHtml(formatNumber(value))}</span>
      </div>
      <div class="stack-track">
        <div class="stack-fill" style="width:${(value / max) * 100}%"></div>
      </div>
    `;
    container.appendChild(row);
  }
}

function renderRecentList(container, items, emptyText) {
  container.innerHTML = "";
  if (!items.length) {
    container.innerHTML = `<p class="empty-state">${escapeHtml(emptyText)}</p>`;
    return;
  }

  for (const item of items) {
    const node = document.createElement("article");
    node.className = "recent-item";
    const summary = buildRecentSummary(item.promptPreview);
    const identifier = item.identifier ? `<span class="muted">${escapeHtml(item.identifier)}</span>` : "";
    const errorBlock =
      !item.success && item.error
        ? `<p class="recent-error">错误：${escapeHtml(item.error)}</p>`
        : "";
    const summaryBlock = summary
      ? `
        <details class="recent-summary">
          <summary>查看请求摘要</summary>
          <p class="muted">${escapeHtml(summary)}</p>
        </details>
      `
      : "";
    node.innerHTML = `
      <div class="recent-top">
        <div class="recent-headline">
          <strong>${escapeHtml(item.userName || item.displayName || item.modelLabel || "-")}</strong>
          ${identifier}
        </div>
        <span class="tag">${escapeHtml(item.modelLabel || item.provider || "-")}</span>
      </div>
      <div class="recent-flags">
        ${item.hasImage ? '<span class="tag">图片</span>' : ""}
        ${item.useWebSearch ? '<span class="tag">搜索</span>' : ""}
        <span class="tag">${item.success ? "成功" : "失败"}</span>
      </div>
      <div class="recent-top recent-meta">
        <span>${formatNumber(item.totalTokens || 0)} tok / ${formatCost(item.responseCost || 0)}</span>
        <span class="muted">${escapeHtml(formatDateTime(item.createdAt))}</span>
      </div>
      ${summaryBlock}
      ${errorBlock}
    `;
    container.appendChild(node);
  }
}

function buildRecentSummary(value) {
  const summary = String(value || "").trim();
  if (!summary) {
    return "";
  }
  if (summary.length <= 120) {
    return summary;
  }
  return `${summary.slice(0, 119)}…`;
}

async function api(url, options = {}) {
  try {
    const init = {
      method: options.method || "GET",
      headers: {}
    };

    if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    const response = await fetch(url, init);
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }

    return {
      ok: response.ok,
      status: response.status,
      ...json
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : "Network request failed"
    };
  }
}

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(Number(value || 0));
}

function formatCost(value) {
  return `$${Number(value || 0).toFixed(4)}`;
}

function formatDateTime(value) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}`;
}

function persist(key, value) {
  localStorage.setItem(key, value);
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function mapRoleLabel(role) {
  if (role === "user") {
    return "你";
  }
  if (role === "assistant") {
    return "模型";
  }
  return "系统";
}
