"use client";

import type {
  AppMeta,
  ChatResponse,
  HealthSnapshot,
  LlmModel,
  ModelHealthStatus,
  ServiceState,
  SessionPayload,
  UserDashboard
} from "@/lib/contracts";
import {
  startTransition,
  useEffect,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent
} from "react";
import { useRouter } from "next/navigation";

import { DistributionList } from "@/components/distribution-list";
import { LaneBoard } from "@/components/lane-board";
import { ShellHeader } from "@/components/shell-header";
import { StatusPill } from "@/components/status-pill";
import { SummaryGrid } from "@/components/summary-grid";
import { getAppMeta, getHealth, getModels, getMyDashboard, getSession, logout, sendChat } from "@/lib/browser-api";
import { clampRatio, formatCost, formatDateTime, formatNumber, formatPercent, truncateText } from "@/lib/format";

type TranscriptEntry = {
  id: string;
  role: "user" | "assistant" | "system";
  title: string;
  meta: string;
  text: string;
};

export function WorkbenchScreen() {
  const router = useRouter();
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [dashboard, setDashboard] = useState<UserDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [useWebSearch, setUseWebSearch] = useState(true);
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [imageName, setImageName] = useState("");
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [isPending, startChatTransition] = useTransition();

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const [nextMeta, nextSession] = await Promise.all([getAppMeta(), getSession()]);

        if (!active) {
          return;
        }

        if (!nextSession.user) {
          startTransition(() => {
            router.replace("/login");
          });
          return;
        }

        const [nextModels, nextHealth, nextDashboard] = await Promise.all([
          getModels(),
          getHealth(),
          getMyDashboard()
        ]);

        if (!active) {
          return;
        }

        setMeta(nextMeta);
        setSession(nextSession);
        setModels(nextModels);
        setHealth(nextHealth);
        setDashboard(nextDashboard);
        setSelectedModelId((current) => current || nextModels[0]?.id || "");
      } catch (nextError) {
        if (!active) {
          return;
        }

        setError(nextError instanceof Error ? nextError.message : "Unable to load the workbench.");
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [router]);

  const selectedModel = models.find((model) => model.id === selectedModelId) || models[0] || null;
  const selectedModelHealth = selectedModel ? health?.modelStatuses[selectedModel.id] : undefined;
  const selectedModelTone = getModelStatusTone(selectedModelHealth);
  const healthyServices = (health?.services || []).filter((service) => service.state === "healthy").length;
  const totalServices = health?.services.length || 0;
  const modelMixMax = Math.max(1, ...((dashboard?.modelMix || []).map((item) => item.count) || [1]));
  const featureTotal = (dashboard?.featureMix || []).reduce((sum, item) => sum + item.value, 0);

  useEffect(() => {
    if (!selectedModel) {
      return;
    }

    if (!selectedModel.supportsSearch) {
      setUseWebSearch(false);
    }

    if (!selectedModel.supportsImage) {
      setImageDataUrl("");
      setImageName("");
    }
  }, [selectedModel]);

  async function refreshWorkbench() {
    const [nextHealth, nextDashboard] = await Promise.all([getHealth(), getMyDashboard()]);
    setHealth(nextHealth);
    setDashboard(nextDashboard);
  }

  async function handleLogout() {
    await logout();
    startTransition(() => {
      router.replace("/login");
    });
  }

  function handleImageChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setImageDataUrl(String(reader.result || ""));
      setImageName(file.name);
    };
    reader.readAsDataURL(file);
  }

  function appendTranscript(entry: Omit<TranscriptEntry, "id">) {
    setTranscript((current) => [
      ...current,
      {
        id: `${Date.now()}_${current.length}`,
        ...entry
      }
    ]);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!selectedModel || (!prompt.trim() && !imageDataUrl)) {
      return;
    }

    appendTranscript({
      role: "user",
      title: selectedModel.label,
      meta: `${selectedModel.provider}${useWebSearch ? " | web search" : ""}${imageDataUrl ? " | image" : ""}`,
      text: prompt.trim() || `[image upload: ${imageName || "unnamed"}]`
    });

    const payload = {
      model: selectedModel.id,
      prompt: prompt.trim(),
      useWebSearch,
      imageDataUrl,
      imageDetail: "auto"
    };

    setPrompt("");
    setImageDataUrl("");
    setImageName("");

    startChatTransition(async () => {
      try {
        const response = await sendChat(payload);
        handleChatResponse(response, selectedModel.label, selectedModel.provider);
        await refreshWorkbench();
      } catch (nextError) {
        appendTranscript({
          role: "system",
          title: "Gateway error",
          meta: "Request failed",
          text: nextError instanceof Error ? nextError.message : "Unknown error"
        });
      }
    });
  }

  function handleChatResponse(response: ChatResponse, modelLabel: string, provider: string) {
    if (!response.ok) {
      appendTranscript({
        role: "system",
        title: "Gateway error",
        meta: "Model call failed",
        text: response.error || "Request failed."
      });
      return;
    }

    appendTranscript({
      role: "assistant",
      title: response.model || modelLabel,
      meta: `${response.provider || provider} | ${response.durationMs} ms | ${formatNumber(
        response.usage?.totalTokens || 0
      )} tok`,
      text: response.text || "The call succeeded, but there was no displayable text in the response."
    });
  }

  if (loading) {
    return (
      <main className="page-shell">
        <ShellHeader current="workbench" title="Loading workbench..." subtitle="Connecting to the platform." />
      </main>
    );
  }

  if (error) {
    return (
      <main className="page-shell">
        <ShellHeader
          current="workbench"
          title="Workbench unavailable"
          subtitle="The frontend could not load the control plane."
        />
        <article className="panel">
          <p className="form-error">{error}</p>
        </article>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <ShellHeader
        current="workbench"
        title="Operator workbench"
        subtitle="Dispatch prompts through one control plane while auth, routing, and provider credentials stay behind backend boundaries."
        user={session?.user}
        onLogout={handleLogout}
      />

      <section className="workspace-hero-grid">
        <article className="panel spotlight-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Dispatch surface</p>
              <h2>{selectedModel?.label || "Select a model"}</h2>
            </div>
            <StatusPill label={selectedModelHealth?.label || "Unknown"} tone={selectedModelTone} />
          </div>

          <div className="spotlight-grid">
            <article className="spotlight-card">
              <span>Serving profile</span>
              <strong>{selectedModel?.provider || "-"}</strong>
              <p>{selectedModel?.description || "Choose a model from the switchboard to load its runtime profile."}</p>
              <div className="chip-row">
                <span className={selectedModel?.supportsSearch ? "chip active" : "chip"}>Web search</span>
                <span className={selectedModel?.supportsImage ? "chip active" : "chip"}>Image input</span>
              </div>
            </article>

            <article className="spotlight-card">
              <span>Runtime posture</span>
              <strong>
                {healthyServices}/{totalServices || 0} services healthy
              </strong>
              <p>
                {meta?.deploymentTarget || "Deployment target unavailable"} | {meta?.stage || "unknown stage"} |{" "}
                {meta?.storageMode || "storage unknown"}
              </p>
              <div className="chip-row">
                <span className={meta?.proxyBaseUrlConfigured ? "chip active" : "chip warning"}>LiteLLM proxy</span>
                <span className="chip active">{meta?.backendApp || "api-gateway"}</span>
              </div>
            </article>
          </div>

          <LaneBoard
            items={[
              {
                id: "frontend",
                eyebrow: "Public edge",
                title: meta?.frontendApp || "frontend/web",
                owner: "Page shell and same-origin API proxy",
                detail: "Operators work here, but provider names and credentials stay out of this layer.",
                sourceLabel: "Deploy note",
                sourceDetail: "Set FLOWMIND_API_BASE_URL on the frontend deployment.",
                tone: "accent",
                statusLabel: meta?.stage?.toUpperCase() || "READY"
              },
              {
                id: "gateway",
                eyebrow: "Boundary",
                title: "api-gateway",
                owner: "Auth, chat dispatch, health, dashboards, storage",
                detail: "This is the public API boundary and the only layer the browser should call.",
                sourceLabel: "Source of truth",
                sourceDetail: "backend/services/api-gateway",
                tone: health?.services.find((service) => service.name === "api-gateway")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "api-gateway")?.state || "unknown"
              },
              {
                id: "agent",
                eyebrow: "Private runtime",
                title: "agent-orchestrator",
                owner: "Planning, tools, future agent workflows",
                detail: "Keep long-running and internal orchestration logic here instead of leaking it into frontend routes.",
                sourceLabel: "Service lane",
                sourceDetail: "backend/services/agent-orchestrator",
                tone: health?.services.find((service) => service.name === "agent-orchestrator")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "agent-orchestrator")?.state || "unknown"
              },
              {
                id: "router",
                eyebrow: "AI router",
                title: "LiteLLM",
                owner: "Provider routing and upstream credentials",
                detail: "Stable model IDs stay public. Provider aliases and keys stay inside the router.",
                sourceLabel: "Routing config",
                sourceDetail: "gateways/litellm/flowmind_proxy.yaml",
                tone: health?.services.find((service) => service.name === "litellm-gateway")?.state || "unknown",
                statusLabel: health?.services.find((service) => service.name === "litellm-gateway")?.state || "unknown"
              }
            ]}
          />
        </article>

        <article className="panel panel-stack runtime-side-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Runbook</p>
              <h2>What changes where</h2>
            </div>
          </div>

          <div className="runbook-grid">
            <article className="ops-note">
              <strong>Public catalog</strong>
              <p>Keep public model IDs and capability flags in `backend/services/api-gateway/src/modules/catalog/model-catalog.ts`.</p>
            </article>
            <article className="ops-note">
              <strong>Provider routing</strong>
              <p>Map those stable IDs to real upstream models in `gateways/litellm/flowmind_proxy.yaml`.</p>
            </article>
            <article className="ops-note">
              <strong>Frontend rule</strong>
              <p>Do not hardcode provider model names in page code or agent logic. Read the catalog from `/api/models`.</p>
            </article>
            <article className="ops-note">
              <strong>Release smoke</strong>
              <p>After a model swap, verify `/api/health`, `/api/models`, plain text chat, search, and image input for the affected model.</p>
            </article>
          </div>

          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Runtime checks</p>
              <h2>Service readiness</h2>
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
        </article>
      </section>

      <section className="workspace-grid">
        <aside className="panel stack-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Switchboard</p>
              <h2>Model catalog</h2>
            </div>
          </div>

          <div className="stack-list">
            {models.map((model) => {
              const status = health?.modelStatuses[model.id];
              return (
                <button
                  key={model.id}
                  type="button"
                  className={selectedModelId === model.id ? "model-button active" : "model-button"}
                  onClick={() => setSelectedModelId(model.id)}
                >
                  <div className="model-card-top">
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
                </button>
              );
            })}
          </div>
        </aside>

        <section className="panel main-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Prompt lane</p>
              <h2>{selectedModel?.label || "Select a model"}</h2>
            </div>
            <StatusPill label={selectedModelHealth?.label || "Unknown"} tone={selectedModelTone} />
          </div>

          <form className="composer-form" onSubmit={handleSubmit}>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Ask the runtime to reason, summarize, compare routes, or validate a workflow path."
              rows={8}
            />

            <div className="composer-row">
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={useWebSearch}
                  onChange={(event) => setUseWebSearch(event.target.checked)}
                  disabled={!selectedModel?.supportsSearch}
                />
                <span>Enable web search augmentation</span>
              </label>

              <label className="file-field">
                <span>Image input</span>
                <input type="file" accept="image/*" onChange={handleImageChange} disabled={!selectedModel?.supportsImage} />
              </label>
            </div>

            {imageName ? <p className="field-note">Attached: {imageName}</p> : null}

            <button type="submit" className="primary-button" disabled={isPending}>
              {isPending ? "Dispatching..." : "Dispatch through gateway"}
            </button>
          </form>

          <div className="transcript-list">
            {transcript.length === 0 ? (
              <article className="message-card system">
                <div className="message-head">
                  <strong>Cold start</strong>
                  <span>No interaction yet</span>
                </div>
                <p>The first request will appear here with model, latency, token usage, and gateway status.</p>
              </article>
            ) : (
              transcript.map((entry) => (
                <article key={entry.id} className={`message-card ${entry.role}`}>
                  <div className="message-head">
                    <strong>{entry.title}</strong>
                    <span>{entry.meta}</span>
                  </div>
                  <p>{entry.text}</p>
                </article>
              ))
            )}
          </div>
        </section>

        <aside className="panel panel-stack">
          <SummaryGrid
            items={[
              {
                label: "Requests",
                value: formatNumber(dashboard?.summary.requestCount),
                note: "Personal request volume"
              },
              {
                label: "Success rate",
                value: formatPercent(dashboard?.summary.successRate),
                note: "Requests resolved without gateway error"
              },
              {
                label: "Tokens",
                value: formatNumber(dashboard?.summary.totalTokens),
                note: "Prompt and completion combined"
              },
              {
                label: "Spend",
                value: formatCost(dashboard?.summary.responseCost),
                note: "Reported by LiteLLM response headers"
              }
            ]}
          />

          <DistributionList
            eyebrow="Usage mix"
            title="Model distribution"
            emptyLabel="No model usage data yet."
            items={(dashboard?.modelMix || []).slice(0, 4).map((item) => ({
              id: item.modelId,
              label: item.label,
              meta: `${item.provider} | ${formatPercent(item.successRate)}`,
              value: formatNumber(item.count),
              ratio: clampRatio(item.count / modelMixMax),
              note: `${formatNumber(item.totalTokens)} tok | ${formatCost(item.responseCost)}`
            }))}
          />

          <DistributionList
            eyebrow="Feature mix"
            title="Tool usage"
            emptyLabel="No feature usage yet."
            items={(dashboard?.featureMix || []).map((item) => ({
              id: item.label,
              label: item.label,
              value: formatNumber(item.value),
              ratio: clampRatio(featureTotal ? item.value / featureTotal : 0),
              note: "Derived from stored request logs."
            }))}
          />

          <section className="distribution-section">
            <div className="section-heading compact">
              <div>
                <p className="eyebrow">Recent</p>
                <h2>Latest requests</h2>
              </div>
            </div>

            <div className="recent-list">
              {(dashboard?.recent || []).length === 0 ? (
                <p className="empty-state">No usage data yet.</p>
              ) : (
                (dashboard?.recent || []).map((item) => (
                  <article key={item.id} className="recent-card">
                    <div className="recent-head">
                      <strong>{item.modelLabel}</strong>
                      <span>{formatDateTime(item.createdAt)}</span>
                    </div>
                    <p>{truncateText(item.promptPreview, 90) || "No prompt preview saved."}</p>
                    <small>
                      {formatNumber(item.totalTokens)} tok | {formatCost(item.responseCost)}
                    </small>
                  </article>
                ))
              )}
            </div>
          </section>
        </aside>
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
