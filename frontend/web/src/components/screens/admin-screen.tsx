"use client";

import type { AdminDashboard, SessionPayload, UserInspector } from "@/lib/contracts";
import { startTransition, useDeferredValue, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { ShellHeader } from "@/components/shell-header";
import { SummaryGrid } from "@/components/summary-grid";
import { getAdminDashboard, getSession, getUserInspector, logout } from "@/lib/browser-api";
import { formatCost, formatDateTime, formatNumber, truncateText } from "@/lib/format";

export function AdminScreen() {
  const router = useRouter();
  const [session, setSession] = useState<SessionPayload | null>(null);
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

        const nextDashboard = await getAdminDashboard(days);
        if (!active) {
          return;
        }

        setSession(nextSession);
        setDashboard(nextDashboard);

        const firstUserId = nextDashboard.userLeaderboard[0]?.userId;
        if (firstUserId) {
          const nextInspector = await getUserInspector(firstUserId, days);
          if (active) {
            setInspector(nextInspector);
          }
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
        title="Administrator console"
        subtitle="Monitor request volume, user behavior, and the state of the multi-service runtime."
        user={session?.user}
        onLogout={handleLogout}
      />

      <section className="admin-layout">
        <article className="panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Overview</p>
              <h2>Platform summary</h2>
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

          {dashboard ? (
            <>
              <SummaryGrid
                items={[
                  {
                    label: "Requests",
                    value: formatNumber(dashboard.summary.requestCount)
                  },
                  {
                    label: "Active users",
                    value: formatNumber(dashboard.summary.activeUsers || 0)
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
                      <span>{item.successRate.toFixed(1)}%</span>
                    </div>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="empty-state">No admin data yet.</p>
          )}
        </article>

        <article className="panel">
          <div className="section-heading compact">
            <div>
              <p className="eyebrow">Inspector</p>
              <h2>{inspector?.user.displayName || "Select a user"}</h2>
            </div>
          </div>

          {inspector ? (
            <>
              <SummaryGrid
                items={[
                  {
                    label: "Requests",
                    value: formatNumber(inspector.summary.requestCount)
                  },
                  {
                    label: "Success rate",
                    value: `${inspector.summary.successRate.toFixed(1)}%`
                  },
                  {
                    label: "Tokens",
                    value: formatNumber(inspector.summary.totalTokens)
                  },
                  {
                    label: "Last seen",
                    value: formatDateTime(inspector.summary.lastSeen)
                  }
                ]}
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
                      {item.success ? "success" : "failed"} · {formatNumber(item.totalTokens)} tok ·{" "}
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
    </main>
  );
}
