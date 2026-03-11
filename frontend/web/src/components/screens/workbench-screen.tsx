"use client";

import type {
  ChatResponse,
  HealthSnapshot,
  LlmModel,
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

import { ShellHeader } from "@/components/shell-header";
import { SummaryGrid } from "@/components/summary-grid";
import { getAppMeta, getHealth, getModels, getMyDashboard, getSession, logout, sendChat } from "@/lib/browser-api";
import { formatCost, formatDateTime, formatNumber, truncateText } from "@/lib/format";

type TranscriptEntry = {
  id: string;
  role: "user" | "assistant" | "system";
  title: string;
  meta: string;
  text: string;
};

export function WorkbenchScreen() {
  const router = useRouter();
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
        await getAppMeta();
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

        const [nextModels, nextHealth, nextDashboard] = await Promise.all([
          getModels(),
          getHealth(),
          getMyDashboard()
        ]);

        if (!active) {
          return;
        }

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
  const selectedModelHealth = selectedModel ? health?.modelStatuses[selectedModel.id] : null;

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
      meta: `${selectedModel.provider}${useWebSearch ? " · web search" : ""}${imageDataUrl ? " · image" : ""}`,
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
      meta: `${response.provider || provider} · ${response.durationMs} ms · ${formatNumber(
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
        <ShellHeader current="workbench" title="Workbench unavailable" subtitle="The frontend could not load the new backend." />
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
        subtitle="Run chat requests through the API gateway and keep model routing behind LiteLLM."
        user={session?.user}
        onLogout={handleLogout}
      />

      <section className="workspace-grid">
        <aside className="panel stack-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Models</p>
              <h2>Catalog</h2>
            </div>
          </div>

          <div className="stack-list">
            {models.map((model) => (
              <button
                key={model.id}
                type="button"
                className={selectedModelId === model.id ? "model-button active" : "model-button"}
                onClick={() => setSelectedModelId(model.id)}
              >
                <strong>{model.label}</strong>
                <span>{model.provider}</span>
                <p>{model.description}</p>
                <small>{health?.modelStatuses[model.id]?.label || "Unknown"}</small>
              </button>
            ))}
          </div>

          <div className="service-mini-list">
            {(health?.services || []).map((service) => (
              <div key={service.name} className="service-mini-row">
                <strong>{service.name}</strong>
                <span>{service.state}</span>
              </div>
            ))}
          </div>
        </aside>

        <section className="panel main-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Composer</p>
              <h2>{selectedModel?.label || "Select a model"}</h2>
            </div>
            <strong>{selectedModelHealth?.label || "Unknown"}</strong>
          </div>

          <form className="composer-form" onSubmit={handleSubmit}>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Ask the agent runtime, test a prompt, or run a multi-model idea."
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
                <span>Enable web search</span>
              </label>

              <label className="file-field">
                <span>Image input</span>
                <input type="file" accept="image/*" onChange={handleImageChange} disabled={!selectedModel?.supportsImage} />
              </label>
            </div>

            {imageName ? <p className="field-note">Attached: {imageName}</p> : null}

            <button type="submit" className="primary-button" disabled={isPending}>
              {isPending ? "Sending..." : "Send to gateway"}
            </button>
          </form>

          <div className="transcript-list">
            {transcript.length === 0 ? (
              <p className="empty-state">No requests yet. Send the first message from the new workbench.</p>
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

        <aside className="panel stack-panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Usage</p>
              <h2>Personal dashboard</h2>
            </div>
          </div>

          {dashboard ? (
            <>
              <SummaryGrid
                items={[
                  {
                    label: "Requests",
                    value: formatNumber(dashboard.summary.requestCount)
                  },
                  {
                    label: "Success rate",
                    value: `${dashboard.summary.successRate.toFixed(1)}%`
                  },
                  {
                    label: "Tokens",
                    value: formatNumber(dashboard.summary.totalTokens)
                  },
                  {
                    label: "Spend",
                    value: formatCost(dashboard.summary.responseCost)
                  }
                ]}
              />

              <div className="recent-list">
                {dashboard.recent.map((item) => (
                  <article key={item.id} className="recent-card">
                    <div className="recent-head">
                      <strong>{item.modelLabel}</strong>
                      <span>{formatDateTime(item.createdAt)}</span>
                    </div>
                    <p>{truncateText(item.promptPreview, 90) || "No prompt preview saved."}</p>
                    <small>
                      {formatNumber(item.totalTokens)} tok · {formatCost(item.responseCost)}
                    </small>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <p className="empty-state">No usage data yet.</p>
          )}
        </aside>
      </section>
    </main>
  );
}
