"use client";

import type {
  AdminDashboard,
  AppMeta,
  HealthSnapshot,
  LlmModel,
  ModelHealthStatus,
  ServiceState,
  SessionPayload,
  UserInspector
} from "@/lib/contracts";
import { startTransition, useDeferredValue, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { DistributionList } from "@/components/distribution-list";
import { LaneBoard } from "@/components/lane-board";
import { ShellHeader } from "@/components/shell-header";
import { StatusPill } from "@/components/status-pill";
import { SummaryGrid } from "@/components/summary-grid";
import {
  getAdminDashboard,
  getAppMeta,
  getHealth,
  getModels,
  getSession,
  getUserInspector,
  logout
} from "@/lib/browser-api";
import { clampRatio, formatCost, formatDateTime, formatNumber, formatPercent, truncateText } from "@/lib/format";

export function AdminScreen() {
  const router = useRouter();
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [dashboard, setDashboard] = useState<AdminDashboard | null>(null);
  const [inspector, setInspector] = useState<UserInspector | null>(null);
  const [days, setDays] = useState(30);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const nextSession = await getSession();
        if (!active) {
          return;
        }

        if (!nextSession.user) {
          startTransition(() => {
            router.replace("/login");
          });
          return;
        }

        if (nextSession.user.role !== "admin") {
          startTransition(() => {
            router.replace("/workbench");
          });
          return;
        }

        const [nextDashboard, nextMeta, nextHealth, nextModels] = await Promise.all([
          getAdminDashboard(days),
          getAppMeta(),
          getHealth(),
          getModels()
        ]);

        if (!active) {
          return;
        }

        setSession(nextSession);
        setDashboard(nextDashboard);
        setMeta(nextMeta);
        setHealth(nextHealth);
        setModels(nextModels);

        const firstUserId = nextDashboard.userLeaderboard[0]?.userId;
        if (firstUserId) {
          const nextInspector = await getUserInspector(firstUserId, days);
          if (active) {
            setInspector(nextInspector);
          }
        } else {
          setInspector(null);
        }
      } catch (nextError) {
        if (!active) {
          return;
        }

        setError(nextError instanceof Error ? nextError.message : "Unable to load the admin console.");
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [days, router]);

  async function handleLogout() {
    await logout();
    startTransition(() => {
      router.replace("/login");
    });
  }

  async function handleSelectUser(userId: string) {
    try {
      const nextInspector = await getUserInspector(userId, days);
      setInspector(nextInspector);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Unable to inspect the selected user.");
    }
  }

  const filteredUsers = (dashboard?.userLeaderboard || []).filter((item) => {
    if (!deferredSearch.trim()) {
      return true;
    }

    const haystack = `${item.displayName} ${item.identifier}`.toLowerCase();
    return haystack.includes(deferredSearch.trim().toLowerCase());
  });
  const healthyServices = (health?.services || []).filter((service) => service.state === "healthy").length;
  const providerMixMax = Math.max(1, ...((dashboard?.providerMix || []).map((item) => item.count) || [1]));
  const modelMixMax = Math.max(1, ...((dashboard?.modelMix || []).map((item) => item.count) || [1]));
  const featureTotal = (dashboard?.featureMix || []).reduce((sum, item) => sum + item.value, 0);

  if (loading) {
    return (
      <main className="page-shell">
        <ShellHeader current="admin" title="Loading admin console..." subtitle="Pulling platform data from the API gateway." />
      </main>
    );
  }

  if (error) {
    return (
      <main className="page-shell">
        <ShellHeader current="admin" title="Admin console unavailable" subtitle="The frontend could not load admin data." />
        <article className="panel">
          <p className="form-error">{error}</p>
        </article>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <ShellHeader
        current="admin"
        title="Operations board"
        subtitle="Make the system readable by layer: public edge, API boundary, private runtime, AI router, and user traffic."
        user={session?.user}
        onLogout={handleLogout}
      />

      <section className="ops-hero-grid">
        <article className="panel spotlight-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">System topology</p>
              <h2>Who owns what</h2>
            </div>
            <StatusPill label={meta?.stage?.toUpperCase() || "UNKNOWN"} tone="accent" />
          </div>

          <p className="section-intro">
            Keep the browser thin, keep public contracts inside the gateway, keep orchestration private, and keep
            provider-specific routing inside LiteLLM.
          </p>

          <LaneBoard
            items={[
              {
                id: "frontend",
                eyebrow: "Public edge",
                title: meta?.frontendApp || "frontend/web",
                owner: "Pages, proxy routes, browser session state",
                detail: "This lane should render screens and proxy requests only. It should not know provider names or secrets.",
                sourceLabel: "Deploy note",
                sourceDetail: "Set FLOWMIND_API_BASE_URL on the frontend deployment.",
                tone: "accent",
                statusLabel: meta?.deploymentTarget || "frontend"
              },
              {
                id: "gateway",
                eyebrow: "HTTP boundary",
                title: meta?.backendApp || "api-gateway",
                owner: "Auth, chat dispatch, health, dashboards, Mongo access",
                detail: "This is the public contract layer and the only service the frontend should call directly.",
                sourceLabel: "Source of truth",
                sourceDetail: "backend/services/api-gateway",
                tone: health?.services.find((service) => service.name === "api-gateway")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "api-gateway")?.state || "unknown"
              },
              {
                id: "agent",
                eyebrow: "Private runtime",
                title: "agent-orchestrator",
                owner: "Planning, tools, internal workflow execution",
                detail: "Future agent runtime behavior should stay here rather than being coupled to frontend routes or browser state.",
                sourceLabel: "Service lane",
                sourceDetail: "backend/services/agent-orchestrator",
                tone: health?.services.find((service) => service.name === "agent-orchestrator")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "agent-orchestrator")?.state || "unknown"
              },
              {
                id: "litellm",
                eyebrow: "AI router",
                title: "LiteLLM gateway",
                owner: "Provider routing, aliases, retries, credentials",
                detail: "Stable public model IDs map to upstream provider models here, not in page code and not in agent logic.",
                sourceLabel: "Routing config",
                sourceDetail: "gateways/litellm/flowmind_proxy.yaml",
                tone: health?.services.find((service) => service.name === "litellm-gateway")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "litellm-gateway")?.state || "unknown"
              }
            ]}
          />
        </article>

        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Platform summary</p>
              <h2>Operator watchlist</h2>
            </div>
            <div className="range-tabs">
              {[7, 14, 30].map((range) => (
                <button
                  key={range}
                  type="button"
                  className={range === days ? "tab-button active" : "tab-button"}
                  onClick={() => setDays(range)}
                >
                  {range}d
                </button>
              ))}
            </div>
          </div>

          <SummaryGrid
            items={[
              {
                label: "Requests",
                value: formatNumber(dashboard?.summary.requestCount),
                note: "Platform traffic over the selected range"
              },
              {
                label: "Active users",
                value: formatNumber(dashboard?.summary.activeUsers || 0),
                note: "Users seen in stored request logs"
              },
              {
                label: "Healthy services",
                value: `${healthyServices}/${health?.services.length || 0}`,
                note: "Service health aggregated by the gateway"
              },
              {
                label: "Spend",
                value: formatCost(dashboard?.summary.responseCost),
                note: "Cost reported by LiteLLM response headers"
              }
            ]}
          />

          <div className="runbook-grid">
            <article className="ops-note">
              <strong>Frontend deploy</strong>
              <p>When `frontend/web` returns 503 on `/api/meta`, check `FLOWMIND_API_BASE_URL` on the frontend deployment first.</p>
            </article>
            <article className="ops-note">
              <strong>Proxy config</strong>
              <p>{meta?.proxyBaseUrlConfigured ? "LiteLLM proxy is configured in the backend lane." : "LiteLLM proxy is not configured for this environment."}</p>
            </article>
            <article className="ops-note">
              <strong>Storage mode</strong>
              <p>{meta?.storageMode || "unknown"} stores dashboard and inspector data behind the gateway boundary.</p>
            </article>
            <article className="ops-note">
              <strong>Stack commands</strong>
              <p>Use `npm run stack:up`, `npm run stack:restart`, `npm run stack:status`, and `npm run smoke:stack` for repeatable operations.</p>
            </article>
          </div>
        </article>
      </section>

      <section className="ops-runtime-grid">
        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Runtime health</p>
              <h2>Service board</h2>
            </div>
          </div>

          <div className="service-status-grid">
            {(health?.services || []).map((service) => (
              <article key={service.name} className="service-card">
                <div className="service-card-head">
                  <strong>{service.name}</strong>
                  <StatusPill label={service.state} tone={service.state} />
                </div>
                <p>{service.detail}</p>
              </article>
            ))}
          </div>

          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Platform recent</p>
              <h2>Newest traffic</h2>
            </div>
          </div>

          <div className="recent-list">
            {(dashboard?.recent || []).slice(0, 6).map((item) => (
              <article key={item.id} className="recent-card">
                <div className="recent-head">
                  <strong>{item.userName}</strong>
                  <span>{formatDateTime(item.createdAt)}</span>
                </div>
                <p>{truncateText(item.promptPreview, 100) || "No prompt preview saved."}</p>
                <small>
                  {item.modelLabel} | {formatNumber(item.totalTokens)} tok | {item.success ? "success" : "failed"}
                </small>
              </article>
            ))}
          </div>
        </article>

        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Model routing</p>
              <h2>Catalog health</h2>
            </div>
          </div>

          <div className="catalog-health-grid">
            {models.map((model) => {
              const status = health?.modelStatuses[model.id];
              return (
                <article key={model.id} className="catalog-health-card">
                  <div className="catalog-health-head">
                    <div>
                      <strong>{model.label}</strong>
                      <span>{model.provider}</span>
                    </div>
                    <StatusPill label={status?.label || "Unknown"} tone={getModelStatusTone(status)} />
                  </div>
                  <p>{model.description}</p>
                  <div className="chip-row">
                    <span className={model.supportsSearch ? "chip active" : "chip"}>Search</span>
                    <span className={model.supportsImage ? "chip active" : "chip"}>Image</span>
                  </div>
                </article>
              );
            })}
          </div>

          <DistributionList
            eyebrow="Routing mix"
            title="Provider distribution"
            emptyLabel="No provider usage data yet."
            items={(dashboard?.providerMix || []).map((item) => ({
              id: item.provider,
              label: item.provider,
              value: formatNumber(item.count),
              ratio: clampRatio(item.count / providerMixMax),
              note: `${formatNumber(item.totalTokens)} tok | ${formatCost(item.responseCost)}`
            }))}
          />

          <DistributionList
            eyebrow="Feature distribution"
            title="Search and image usage"
            emptyLabel="No feature data yet."
            items={(dashboard?.featureMix || []).map((item) => ({
              id: item.label,
              label: item.label,
              value: formatNumber(item.value),
              ratio: clampRatio(featureTotal ? item.value / featureTotal : 0),
              note: "Aggregated from request metadata."
            }))}
          />
        </article>
      </section>

      <section className="admin-layout">
        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">User analysis</p>
              <h2>Traffic leaderboard</h2>
            </div>
          </div>

          <SummaryGrid
            items={[
              {
                label: "Success rate",
                value: formatPercent(dashboard?.summary.successRate),
                note: "Across all recorded requests"
              },
              {
                label: "Total tokens",
                value: formatNumber(dashboard?.summary.totalTokens),
                note: "Prompt and completion combined"
              },
              {
                label: "Search calls",
                value: formatNumber(dashboard?.summary.searchCount),
                note: "Requests with search tool enabled"
              },
              {
                label: "Image calls",
                value: formatNumber(dashboard?.summary.imageCount),
                note: "Requests containing image input"
              }
            ]}
          />

          <div className="table-toolbar">
            <input
              className="search-input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search a user by name or identifier"
            />
          </div>

          <div className="leaderboard">
            {filteredUsers.map((item) => (
              <button
                key={item.userId}
                type="button"
                className={inspector?.user.id === item.userId ? "leader-row active" : "leader-row"}
                onClick={() => handleSelectUser(item.userId)}
              >
                <div>
                  <strong>{item.displayName}</strong>
                  <span>{item.identifier || item.userId}</span>
                </div>
                <div>
                  <strong>{formatNumber(item.requestCount)}</strong>
                  <span>{formatPercent(item.successRate)}</span>
                </div>
              </button>
            ))}
          </div>
        </article>

        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Selected user</p>
              <h2>{inspector?.user.displayName || "Select a user"}</h2>
            </div>
          </div>

          {inspector ? (
            <>
              <SummaryGrid
                items={[
                  {
                    label: "Requests",
                    value: formatNumber(inspector.summary.requestCount),
                    note: inspector.user.email || inspector.user.phone || inspector.user.id
                  },
                  {
                    label: "Success rate",
                    value: formatPercent(inspector.summary.successRate),
                    note: "Per-user request health"
                  },
                  {
                    label: "Tokens",
                    value: formatNumber(inspector.summary.totalTokens),
                    note: "Usage volume"
                  },
                  {
                    label: "Last seen",
                    value: formatDateTime(inspector.summary.lastSeen),
                    note: inspector.user.role
                  }
                ]}
              />

              <DistributionList
                eyebrow="User mix"
                title="Per-user model usage"
                emptyLabel="No user model data yet."
                items={inspector.modelMix.map((item) => ({
                  id: item.modelId,
                  label: item.label,
                  meta: `${item.provider} | ${formatPercent(item.successRate)}`,
                  value: formatNumber(item.count),
                  ratio: clampRatio(item.count / Math.max(1, ...inspector.modelMix.map((entry) => entry.count))),
                  note: `${formatNumber(item.totalTokens)} tok | ${formatCost(item.responseCost)}`
                }))}
              />

              <div className="recent-list">
                {inspector.recent.map((item) => (
                  <article key={item.id} className="recent-card">
                    <div className="recent-head">
                      <strong>{item.modelLabel}</strong>
                      <span>{formatDateTime(item.createdAt)}</span>
                    </div>
                    <p>{truncateText(item.promptPreview, 90) || "No prompt preview saved."}</p>
                    <small>
                      {item.success ? "success" : "failed"} | {formatNumber(item.totalTokens)} tok |{" "}
                      {formatCost(item.responseCost)}
                    </small>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <p className="empty-state">Select a user from the leaderboard.</p>
          )}
        </article>
      </section>

      <section className="ops-runtime-grid">
        <article className="panel panel-stack">
          <DistributionList
            eyebrow="Traffic mix"
            title="Model volume"
            emptyLabel="No model distribution data yet."
            items={(dashboard?.modelMix || []).map((item) => ({
              id: item.modelId,
              label: item.label,
              meta: `${item.provider} | ${formatPercent(item.successRate)}`,
              value: formatNumber(item.count),
              ratio: clampRatio(item.count / modelMixMax),
              note: `${formatNumber(item.totalTokens)} tok | ${formatCost(item.responseCost)}`
            }))}
          />
        </article>

        <article className="panel panel-stack">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Operator note</p>
              <h2>Model switching policy</h2>
            </div>
          </div>

          <div className="runbook-grid">
            <article className="ops-note">
              <strong>Public IDs</strong>
              <p>Keep stable public model IDs in `backend/services/api-gateway/src/modules/catalog/model-catalog.ts`.</p>
            </article>
            <article className="ops-note">
              <strong>Real routing</strong>
              <p>Map those IDs to upstream providers in `gateways/litellm/flowmind_proxy.yaml`.</p>
            </article>
            <article className="ops-note">
              <strong>No hardcoding</strong>
              <p>Do not hardcode provider model names in frontend pages or agent logic.</p>
            </article>
            <article className="ops-note">
              <strong>Capability sync</strong>
              <p>When capability changes, update `supportsSearch` and `supportsImage` alongside the routing config.</p>
            </article>
            <article className="ops-note">
              <strong>Smoke path</strong>
              <p>After switching a model, smoke-test `/api/health`, `/api/models`, plain text chat, search, and image input before release.</p>
            </article>
            <article className="ops-note">
              <strong>Docs source</strong>
              <p>Keep the guidance aligned with the current single-source development guide in `README.md`.</p>
            </article>
          </div>
        </article>
      </section>
    </main>
  );
}

function getModelStatusTone(status: ModelHealthStatus | null | undefined): ServiceState {
  if (!status || status.ok === null) {
    return "unknown";
  }

  if (status.ok) {
    return "healthy";
  }

  return status.label.toLowerCase() === "offline" ? "offline" : "degraded";
}
