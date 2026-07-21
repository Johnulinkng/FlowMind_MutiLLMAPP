"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import React from "react";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface DailyPoint { day: string; label: string; requestCount: number; totalTokens: number; responseCost: number; }
interface HourlyPoint { hour: number; label: string; requestCount: number; totalTokens: number; }
interface ModelMix { modelId: string; label: string; provider: string; count: number; totalTokens: number; responseCost: number; successRate: number; }
interface UserLeaderboard { userId: string; displayName: string; identifier: string; role: string; requestCount: number; totalTokens: number; responseCost: number; successRate: number; averageDurationMs: number; lastSeen: string | null; }
interface RecentItem { id: string; createdAt: string; success: boolean; promptPreview: string; totalTokens: number; responseCost: number; durationMs: number; userId: string; userName: string; modelLabel: string; provider: string; error: string; }
interface DocItem { id: string; filename: string; mimeType: string; sizeBytes: number; type: string; parseStatus: string; uploadedAt: string; lawyerId: string; caseId: string; }
interface UserItem { id: string; displayName: string; email: string; phone: string; role: string; createdAt: string; lastLoginAt: string | null; requestCount: number; totalTokens: number; responseCost: number; lastSeen: string | null; }

interface OverviewData {
  summary: {
    userCount: number; activeUsers: number; requestCount: number;
    successCount: number; failureCount: number; successRate: number;
    totalTokens: number; promptTokens: number; completionTokens: number;
    responseCost: number; averageDurationMs: number; searchCount: number;
    imageCount: number; docCount: number; caseCount: number; sessionCount: number;
    lastSeen: string | null; avgTpm: number;
  };
  daily: DailyPoint[];
  hourly: HourlyPoint[];
  modelMix: ModelMix[];
  userLeaderboard: UserLeaderboard[];
  recent: RecentItem[];
  recentDocs: DocItem[];
  recentUsers: UserItem[];
}

interface FileListData { files: DocItem[]; total: number; page: number; }
interface UserListData { users: UserItem[]; total: number; page: number; }

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function fmt(n: number, dec = 0) { return n.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function fmtTime(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("en-US", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
function fmtDate(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("en-US", { year: "numeric", month: "short", day: "2-digit" });
}

// ─────────────────────────────────────────────────────────────────────────────
// SVG Chart Components
// ─────────────────────────────────────────────────────────────────────────────

function LineChart({ data }: { data: DailyPoint[] }) {
  if (!data || data.length === 0) return <div className="chart-empty">NO DATA</div>;
  const W = 700, H = 220, PL = 50, PR = 60, PT = 24, PB = 36;
  const gw = W - PL - PR, gh = H - PT - PB;
  
  const maxReq = Math.max(...data.map(d => d.requestCount), 1);
  const maxTok = Math.max(...data.map(d => d.totalTokens), 1);
  
  // Safe mapping for X-axis (prevent division by zero when only 1 data point)
  const span = Math.max(data.length - 1, 1);
  const xs = data.map((_, i) => PL + (data.length === 1 ? gw / 2 : (i / span) * gw));
  
  const reqY = data.map(d => PT + gh - (d.requestCount / maxReq) * gh);
  const tokY = data.map(d => PT + gh - (d.totalTokens / maxTok) * gh);
  
  const path = (ys: number[]) => {
    if (ys.length === 1) return `M${xs[0]-4},${ys[0]} L${xs[0]+4},${ys[0]}`;
    return ys.map((y, i) => `${i === 0 ? "M" : "L"}${xs[i].toFixed(1)},${y.toFixed(1)}`).join(" ");
  };
  const area = (ys: number[]) => {
    if (ys.length === 1) {
      return `M${xs[0]-4},${ys[0]} L${xs[0]+4},${ys[0]} L${xs[0]+4},${PT+gh} L${xs[0]-4},${PT+gh} Z`;
    }
    return `${path(ys)} L${xs[xs.length - 1].toFixed(1)},${(PT + gh).toFixed(1)} L${xs[0].toFixed(1)},${(PT + gh).toFixed(1)} Z`;
  };
  
  const ticks = 4;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }}>
      <defs>
        <linearGradient id="reqGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.15" /><stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0" /></linearGradient>
        <linearGradient id="tokGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--text-muted)" stopOpacity="0.1" /><stop offset="100%" stopColor="var(--text-muted)" stopOpacity="0" /></linearGradient>
      </defs>
      
      {/* Grid Lines */}
      {Array.from({ length: ticks }, (_, i) => {
        const y = PT + (gh / (ticks - 1)) * i;
        return <line key={`grid-${i}`} x1={PL} x2={W - PR} y1={y} y2={y} stroke="var(--border)" strokeWidth="1" strokeDasharray="4,4" />;
      })}
      
      {/* Areas */}
      <path d={area(reqY)} fill="url(#reqGrad)" />
      <path d={area(tokY)} fill="url(#tokGrad)" />
      
      {/* Lines */}
      <path d={path(reqY)} fill="none" stroke="var(--accent-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d={path(tokY)} fill="none" stroke="var(--text-muted)" strokeWidth="1.5" strokeDasharray="4,4" strokeLinecap="round" strokeLinejoin="round" />
      
      {/* Data Points (when data length is small) */}
      {data.length <= 14 && data.map((d, i) => (
        <g key={`points-${i}`}>
          <circle cx={xs[i]} cy={reqY[i]} r={3.5} fill="var(--bg-card)" stroke="var(--accent-primary)" strokeWidth="2" />
          <circle cx={xs[i]} cy={tokY[i]} r={3} fill="var(--bg-card)" stroke="var(--text-muted)" strokeWidth="1.5" />
        </g>
      ))}

      {/* X Axis Labels */}
      {data.filter((_, i) => i % Math.max(1, Math.floor(data.length / 7)) === 0 || i === data.length - 1).map((d, j, arr) => {
        const origIdx = data.indexOf(d);
        return <text key={`xlabel-${j}`} x={xs[origIdx]} y={H - 8} textAnchor="middle" fill="var(--text-muted)" fontSize="10" className="tabular">{d.label}</text>;
      })}
      
      {/* Y Axis L Labels (Reqs) */}
      {Array.from({ length: ticks }, (_, i) => {
        const v = Math.round((maxReq / (ticks - 1)) * (ticks - 1 - i));
        const y = PT + (gh / (ticks - 1)) * i;
        return <text key={`yreq-${i}`} x={PL - 12} y={y + 3} textAnchor="end" fill="var(--text-secondary)" fontSize="10" className="tabular">{v}</text>;
      })}
      
      {/* Y Axis R Labels (Tokens) */}
      {Array.from({ length: ticks }, (_, i) => {
        const v = Math.round((maxTok / (ticks - 1)) * (ticks - 1 - i));
        const y = PT + (gh / (ticks - 1)) * i;
        return <text key={`ytok-${i}`} x={W - PR + 12} y={y + 3} textAnchor="start" fill="var(--text-muted)" fontSize="10" className="tabular">{v > 9999 ? `${(v / 1000).toFixed(0)}k` : v}</text>;
      })}
      
      {/* Legend */}
      <g transform={`translate(${PL}, 6)`}>
        <circle cx={0} cy={0} r={4} fill="var(--accent-primary)" />
        <text x={10} y={4} fill="var(--text-secondary)" fontSize="10" className="tabular" letterSpacing="0.05em">REQUESTS</text>
        <circle cx={80} cy={0} r={4} fill="var(--text-muted)" />
        <text x={90} y={4} fill="var(--text-secondary)" fontSize="10" className="tabular" letterSpacing="0.05em">TOKENS</text>
      </g>
    </svg>
  );
}

function BarChart({ data }: { data: HourlyPoint[] }) {
  if (!data || data.length === 0) return null;
  const W = 700, H = 160, PL = 36, PR = 16, PT = 12, PB = 24;
  const gw = W - PL - PR, gh = H - PT - PB;
  const barW = gw / Math.max(data.length, 1);
  const maxReq = Math.max(...data.map(d => d.requestCount), 1);
  
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      {/* Y Axis guidelines */}
      <line x1={PL} x2={W - PR} y1={PT} y2={PT} stroke="var(--border)" strokeWidth="1" strokeDasharray="2,6" />
      <line x1={PL} x2={W - PR} y1={PT + gh/2} y2={PT + gh/2} stroke="var(--border)" strokeWidth="1" strokeDasharray="2,6" />
      <line x1={PL} x2={W - PR} y1={PT + gh} y2={PT + gh} stroke="var(--border)" strokeWidth="1" />

      {/* Y Axis Labels */}
      <text x={PL - 8} y={PT + 3} textAnchor="end" fill="var(--text-muted)" fontSize="9" className="tabular">{maxReq}</text>
      <text x={PL - 8} y={PT + gh/2 + 3} textAnchor="end" fill="var(--text-muted)" fontSize="9" className="tabular">{Math.round(maxReq/2)}</text>
      <text x={PL - 8} y={PT + gh + 3} textAnchor="end" fill="var(--text-muted)" fontSize="9" className="tabular">0</text>

      {/* Bars */}
      {data.map((d, i) => {
        const bh = (d.requestCount / maxReq) * gh;
        const x = PL + i * barW + barW * 0.15;
        const y = PT + gh - bh;
        const bw = barW * 0.7;
        const heat = d.requestCount / maxReq;
        const opacity = 0.3 + heat * 0.7;
        return (
          <g key={`bar-${i}`}>
            <rect x={x} y={y} width={bw} height={bh} rx="2" fill="var(--accent-primary)" opacity={opacity} />
            {(i % 4 === 0 || i === 23) && <text x={x + bw / 2} y={H - 4} textAnchor="middle" fill="var(--text-muted)" fontSize="9" className="tabular">{d.label}</text>}
          </g>
        );
      })}
    </svg>
  );
}

const PIE_COLORS = ["#e2e8f0", "#94a3b8", "#64748b", "#475569", "#334155", "#1e293b"];

function DonutChart({ items }: { items: { label: string; value: number }[] }) {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total === 0) return <div className="chart-empty">NO DATA</div>;
  const R = 64, CX = 80, CY = 80, r = 42;
  let angle = -Math.PI / 2;
  const slices = items.map((item, idx) => {
    const pct = item.value / total;
    const startAngle = angle;
    angle += pct * 2 * Math.PI;
    // Tiny gap between slices if not 100%
    const endAngle = angle - (pct < 1 ? 0.05 : 0);
    const x1 = CX + R * Math.cos(startAngle), y1 = CY + R * Math.sin(startAngle);
    const x2 = CX + R * Math.cos(endAngle), y2 = CY + R * Math.sin(endAngle);
    const xi1 = CX + r * Math.cos(startAngle), yi1 = CY + r * Math.sin(startAngle);
    const xi2 = CX + r * Math.cos(endAngle), yi2 = CY + r * Math.sin(endAngle);
    const largeArc = pct > 0.5 ? 1 : 0;
    const d = `M${xi1},${yi1} A${r},${r} 0 ${largeArc} 1 ${xi2},${yi2} L${x2},${y2} A${R},${R} 0 ${largeArc} 0 ${x1},${y1} Z`;
    return { d, color: PIE_COLORS[idx % PIE_COLORS.length], pct, label: item.label, value: item.value };
  });
  return (
    <div className="donut-container">
      <svg viewBox="0 0 160 160" className="donut-svg">
        {slices.map((s, i) => <path key={i} d={s.d} fill={s.color} className="donut-slice" />)}
        <text x={CX} y={CY - 2} textAnchor="middle" fill="var(--text-primary)" fontSize="16" fontWeight="500" className="tabular">{fmt(total)}</text>
        <text x={CX} y={CY + 14} textAnchor="middle" fill="var(--text-muted)" fontSize="9" className="tabular" letterSpacing="0.05em">REQS</text>
      </svg>
      <div className="donut-legend">
        {slices.slice(0, 5).map((s, i) => (
          <div key={i} className="donut-legend-item">
            <span className="donut-legend-swatch" style={{ background: s.color }} />
            <span className="donut-legend-label truncate" title={s.label}>{s.label}</span>
            <span className="donut-legend-value tabular">{(s.pct * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// KPI Card
// ─────────────────────────────────────────────────────────────────────────────

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi-card">
      <div className="kpi-value tabular">{value}</div>
      <div className="kpi-label">{label}</div>
      {sub && <div className="kpi-sub tabular">{sub}</div>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Section wrapper
// ─────────────────────────────────────────────────────────────────────────────

function Section({ title, children, action, className = "" }: { title: string; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={`section-card ${className}`}>
      <div className="section-header">
        <span className="section-title">{title}</span>
        {action && <div className="section-action">{action}</div>}
      </div>
      <div className="section-body">{children}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Table helpers
// ─────────────────────────────────────────────────────────────────────────────

function Th({ children, align = "left", mono = false }: { children: React.ReactNode; align?: string; mono?: boolean }) {
  return <th className={`data-th ${mono ? "tabular" : ""}`} style={{ textAlign: align as any }}>{children}</th>;
}
function Td({ children, align = "left", mono = false, truncate = false }: { children: React.ReactNode; align?: string; mono?: boolean; truncate?: boolean }) {
  return <td className={`data-td ${mono ? "tabular" : ""} ${truncate ? "truncate-td" : ""}`} style={{ textAlign: align as any }}>{children}</td>;
}
function StatusDot({ ok }: { ok: boolean }) {
  return (
    <div className="status-badge" data-ok={ok}>
      <span className="status-dot" />
      {ok ? "SUCCESS" : "ERROR"}
    </div>
  );
}
function Badge({ text, active = false }: { text: string; active?: boolean }) {
  return <span className="badge" data-active={active}>{text}</span>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pagination
// ─────────────────────────────────────────────────────────────────────────────

function Pagination({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / limit);
  if (pages <= 1) return null;
  return (
    <div className="pagination">
      <span className="pagination-info tabular">TOTAL {fmt(total)}</span>
      <div className="pagination-controls">
        {page > 1 && <button onClick={() => onPage(page - 1)}>PREV</button>}
        {Array.from({ length: Math.min(pages, 5) }, (_, i) => {
          const p = pages <= 5 ? i + 1 : page <= 3 ? i + 1 : page + i - 2;
          if (p < 1 || p > pages) return null;
          return <button key={p} onClick={() => onPage(p)} data-active={p === page} className="tabular">{p}</button>;
        })}
        {page < pages && <button onClick={() => onPage(page + 1)}>NEXT</button>}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main page
// ─────────────────────────────────────────────────────────────────────────────

const DAYS_OPTIONS = [7, 30, 90];
const TABS = ["OVERVIEW", "LEADERBOARD", "RECENT LOGS", "DOCUMENTS", "USERS"] as const;
type Tab = typeof TABS[number];

export default function AdminPage() {
  const router = useRouter();
  const [days, setDays] = useState(30);
  const [tab, setTab] = useState<Tab>("OVERVIEW");
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [files, setFiles] = useState<FileListData | null>(null);
  const [users, setUsers] = useState<UserListData | null>(null);
  const [userSearch, setUserSearch] = useState("");
  const [filePage, setFilePage] = useState(1);
  const [userPage, setUserPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [countdown, setCountdown] = useState(30);
  const [expandedReq, setExpandedReq] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/overview?days=${days}`, { credentials: "include" });
      if (res.status === 401 || res.status === 403) { router.replace("/login"); return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setOverview(data);
      setError("");
    } catch (e: any) {
      setError(e.message || "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [days, router]);

  const fetchFiles = useCallback(async (page: number) => {
    const res = await fetch(`/api/admin/files-list?page=${page}&limit=20`, { credentials: "include" });
    if (res.ok) setFiles(await res.json());
  }, []);

  const fetchUsers = useCallback(async (page: number, q: string) => {
    const params = new URLSearchParams({ page: String(page), limit: "20" });
    if (q) params.set("q", q);
    const res = await fetch(`/api/admin/users-list?${params}`, { credentials: "include" });
    if (res.ok) setUsers(await res.json());
  }, []);

  // Auto-refresh
  useEffect(() => {
    fetchOverview();
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = setInterval(() => { setCountdown(30); fetchOverview(); }, 30000);
    if (countRef.current) clearInterval(countRef.current);
    setCountdown(30);
    countRef.current = setInterval(() => setCountdown(c => Math.max(0, c - 1)), 1000);
    return () => { clearInterval(intervalRef.current!); clearInterval(countRef.current!); };
  }, [fetchOverview, days]);

  useEffect(() => { if (tab === "DOCUMENTS") fetchFiles(filePage); }, [tab, filePage, fetchFiles]);
  useEffect(() => { if (tab === "USERS") fetchUsers(userPage, userSearch); }, [tab, userPage, userSearch, fetchUsers]);

  const s = overview?.summary;

  return (
    <div className="admin-layout">
      {/* Top Navbar */}
      <header className="admin-header">
        <div className="header-brand">
          <div className="brand-logo" />
          <span className="brand-name">FLOWMIND ADMIN</span>
          <span className="brand-version tabular">SYS_v2.4</span>
        </div>
        <div className="header-actions">
          <div className="days-toggle">
            {DAYS_OPTIONS.map(d => (
              <button key={d} onClick={() => setDays(d)} data-active={days === d} className="tabular">
                {d}D
              </button>
            ))}
          </div>
          <div className="refresh-status tabular">
            <span className="pulse-dot" />
            REFRESH IN {countdown}s
          </div>
          <button
            className="action-btn"
            onClick={async () => { await fetch("/api/auth/logout", { method: "POST", credentials: "include" }); router.replace("/login"); }}
          >
            SIGNOUT
          </button>
        </div>
      </header>

      <main className="admin-main">
        {loading && (
          <div className="loading-state">
            <span className="spinner" />
            <span>SYNCING TELEMETRY...</span>
          </div>
        )}
        {error && (
          <div className="error-state">
            WARN: {error}
          </div>
        )}

        {!loading && overview && (
          <div className="dashboard-content animate-in">
            {/* KPI Grid */}
            <div className="kpi-grid">
              <KpiCard label="ACTIVE USERS" value={fmt(s!.activeUsers)} sub={`/ ${fmt(s!.userCount)} TOTAL`} />
              <KpiCard label="REQUESTS" value={fmt(s!.requestCount)} sub={`${s!.successRate}% SUCCESS`} />
              <KpiCard label="TOKENS INGESTED" value={s!.totalTokens > 1e6 ? `${(s!.totalTokens / 1e6).toFixed(2)}M` : fmt(s!.totalTokens)} sub={`${fmt(s!.avgTpm)} TPM`} />
              <KpiCard label="COMPUTE COST" value={`$${s!.responseCost.toFixed(4)}`} sub={`AVG ${(s!.averageDurationMs / 1000).toFixed(2)}s`} />
              <KpiCard label="FILES INDEXED" value={fmt(s!.docCount)} sub={`IN ${fmt(s!.caseCount)} CASES`} />
            </div>

            {/* Tab Navigation */}
            <div className="tab-nav">
              {TABS.map(t => (
                <button key={t} onClick={() => setTab(t)} data-active={tab === t}>
                  {t}
                </button>
              ))}
            </div>

            {/* ── OVERVIEW ───────────────────────────────────────────── */}
            {tab === "OVERVIEW" && (
              <div className="content-grid">
                <Section title={`TELEMETRY · LAST ${days} DAYS`} className="col-span-full">
                  <LineChart data={overview.daily} />
                </Section>
                <Section title="24H DISTRIBUTION" className="col-span-2">
                  <BarChart data={overview.hourly} />
                </Section>
                <Section title="MODEL ALLOCATION" className="col-span-1">
                  <DonutChart items={overview.modelMix.slice(0, 5).map(m => ({ label: m.label.replace("Gemini", "GM").replace("Claude", "CL"), value: m.count }))} />
                </Section>
                
                {/* Recent users + docs */}
                <Section title="NEW REGISTRATIONS" className="col-span-1">
                  <div className="table-wrap">
                    <table>
                      <thead><tr><Th>IDENTITY</Th><Th align="right">REQS</Th><Th align="right">JOINED</Th></tr></thead>
                      <tbody>
                        {overview.recentUsers.map(u => (
                          <tr key={u.id}>
                            <Td>
                              <div className="td-primary">{u.displayName}</div>
                              <div className="td-secondary">{u.phone || u.email || u.id.slice(0,8)}</div>
                            </Td>
                            <Td mono align="right">{fmt(u.requestCount)}</Td>
                            <Td mono align="right">{fmtDate(u.createdAt)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Section>
                <Section title="INDEXED DOCUMENTS" className="col-span-2">
                  <div className="table-wrap">
                    <table>
                      <thead><tr><Th>FILENAME</Th><Th align="right">SIZE</Th><Th>STATUS</Th><Th align="right">UPLOADED</Th></tr></thead>
                      <tbody>
                        {overview.recentDocs.slice(0, 10).map(d => (
                          <tr key={d.id}>
                            <Td truncate><span title={d.filename}>{d.filename}</span></Td>
                            <Td mono align="right">{fmtSize(d.sizeBytes)}</Td>
                            <Td><Badge text={d.parseStatus.toUpperCase()} active={d.parseStatus === "completed"} /></Td>
                            <Td mono align="right">{fmtTime(d.uploadedAt)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Section>
              </div>
            )}

            {/* ── LEADERBOARD ────────────────────────────────────────── */}
            {tab === "LEADERBOARD" && (
              <Section title="UTILIZATION RANKING">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <Th mono>#</Th><Th>USER</Th><Th>IDENTITY</Th>
                        <Th align="right">REQS</Th><Th align="right">TOKENS</Th>
                        <Th align="right">COST ($)</Th><Th align="right">SR %</Th>
                        <Th align="right">LATENCY</Th><Th align="right">LAST SEEN</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.userLeaderboard.map((u, i) => (
                        <tr key={u.userId} data-top={i === 0}>
                          <Td mono>{String(i + 1).padStart(2, '0')}</Td>
                          <Td>
                            <div className="td-primary">{u.displayName}</div>
                            <div className="td-secondary">{u.role.toUpperCase()}</div>
                          </Td>
                          <Td mono truncate>{u.identifier}</Td>
                          <Td mono align="right">{fmt(u.requestCount)}</Td>
                          <Td mono align="right">{fmt(u.totalTokens)}</Td>
                          <Td mono align="right">{u.responseCost.toFixed(4)}</Td>
                          <Td mono align="right">{u.successRate.toFixed(1)}</Td>
                          <Td mono align="right">{(u.averageDurationMs / 1000).toFixed(2)}s</Td>
                          <Td mono align="right">{fmtTime(u.lastSeen)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}

            {/* ── RECENT LOGS ────────────────────────────────────────── */}
            {tab === "RECENT LOGS" && (
              <Section title="INVOCATION STREAM (LAST 20)">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><Th align="right">TIMESTAMP</Th><Th>USER</Th><Th>MODEL</Th><Th align="right">TOKENS</Th><Th align="right">LATENCY</Th><Th>STATUS</Th><Th>PROMPT PREVIEW</Th></tr>
                    </thead>
                    <tbody>
                      {overview.recent.map(r => (
                        <React.Fragment key={r.id}>
                          <tr onClick={() => setExpandedReq(expandedReq === r.id ? null : r.id)} className={r.error ? "clickable-row" : ""}>
                            <Td mono align="right">{fmtTime(r.createdAt)}</Td>
                            <Td truncate>{r.userName}</Td>
                            <Td truncate>{r.modelLabel}</Td>
                            <Td mono align="right">{fmt(r.totalTokens)}</Td>
                            <Td mono align="right">{(r.durationMs / 1000).toFixed(2)}s</Td>
                            <Td><StatusDot ok={r.success} /></Td>
                            <Td truncate><span className="text-muted">{r.promptPreview}</span></Td>
                          </tr>
                          {expandedReq === r.id && r.error && (
                            <tr key={`${r.id}-err`} className="error-trace-row">
                              <td colSpan={7}>
                                <div className="error-trace-content mono tabular">{r.error}</div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}

            {/* ── DOCUMENTS ──────────────────────────────────────────── */}
            {tab === "DOCUMENTS" && (
              <Section title="DOCUMENT INDEX">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><Th>FILENAME</Th><Th>TYPE</Th><Th align="right">SIZE</Th><Th>PIPELINE STATUS</Th><Th align="right">UPLOADED</Th><Th>OWNER ID</Th></tr>
                    </thead>
                    <tbody>
                      {files?.files.map(f => (
                        <tr key={f.id}>
                          <Td truncate><span title={f.filename}>{f.filename}</span></Td>
                          <Td mono><Badge text={(f.type || f.mimeType.split("/")[1]).toUpperCase()} /></Td>
                          <Td mono align="right">{fmtSize(f.sizeBytes)}</Td>
                          <Td><Badge text={f.parseStatus.toUpperCase()} active={f.parseStatus === "completed"} /></Td>
                          <Td mono align="right">{fmtTime(f.uploadedAt)}</Td>
                          <Td mono>{f.lawyerId.slice(-8)}</Td>
                        </tr>
                      ))}
                      {!files?.files?.length && <tr><td colSpan={6} className="empty-row">NO DOCUMENTS</td></tr>}
                    </tbody>
                  </table>
                </div>
                {files && <Pagination page={files.page} total={files.total} limit={20} onPage={p => setFilePage(p)} />}
              </Section>
            )}

            {/* ── USERS ──────────────────────────────────────────────── */}
            {tab === "USERS" && (
              <Section
                title="USER DIRECTORY"
                action={
                  <input
                    value={userSearch}
                    onChange={e => { setUserSearch(e.target.value); setUserPage(1); }}
                    placeholder="SEARCH ALIAS / ID..."
                    className="search-input mono"
                  />
                }
              >
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><Th>ALIAS</Th><Th>IDENTITY</Th><Th>ROLE</Th><Th align="right">REQS</Th><Th align="right">TOKENS</Th><Th align="right">COST ($)</Th><Th align="right">JOINED</Th><Th align="right">LAST LOGIN</Th></tr>
                    </thead>
                    <tbody>
                      {users?.users.map(u => (
                        <tr key={u.id}>
                          <Td>{u.displayName}</Td>
                          <Td mono>{u.phone || u.email || "—"}</Td>
                          <Td><Badge text={u.role.toUpperCase()} active={u.role === "admin"} /></Td>
                          <Td mono align="right">{fmt(u.requestCount)}</Td>
                          <Td mono align="right">{fmt(u.totalTokens)}</Td>
                          <Td mono align="right">{u.responseCost.toFixed(4)}</Td>
                          <Td mono align="right">{fmtDate(u.createdAt)}</Td>
                          <Td mono align="right">{fmtTime(u.lastLoginAt)}</Td>
                        </tr>
                      ))}
                      {!users?.users?.length && <tr><td colSpan={8} className="empty-row">NO USERS MATCH</td></tr>}
                    </tbody>
                  </table>
                </div>
                {users && <Pagination page={users.page} total={users.total} limit={20} onPage={p => setUserPage(p)} />}
              </Section>
            )}
          </div>
        )}
      </main>

      <style>{`
        /* 
         * FlowMind Admin Theme - "Cold Luxury / Dark Tech"
         * Conforming to Taste-Skill aesthetics: off-black, silver-grey, sharp contrast,
         * single saturated pop (electric-primary), tabular-nums everywhere for data.
         */
        
        :root {
          --bg-root: #040507;
          --bg-panel: rgba(10, 12, 16, 0.4);
          --bg-card: rgba(10, 12, 16, 0.7);
          --bg-hover: #12141a;
          
          --border: #1a1d24;
          --border-light: #242830;
          
          --text-primary: #f1f5f9;
          --text-secondary: #94a3b8;
          --text-muted: #64748b;
          
          --accent-primary: #e2e8f0; /* Silver / Chrome default accent */
          --accent-emerald: #10b981;
          --accent-amber: #f59e0b;
          --accent-rose: #f43f5e;
        }

        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }

        body {
          background-color: var(--bg-root);
          color: var(--text-primary);
          -webkit-font-smoothing: antialiased;
        }

        .admin-layout {
          font-family: 'Inter', system-ui, sans-serif;
          min-height: 100vh;
          display: flex;
          flex-direction: column;
          background: radial-gradient(circle at 50% 0%, #12151e 0%, var(--bg-root) 100%);
        }

        .mono {
          font-family: ui-monospace, 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', monospace;
          letter-spacing: -0.02em;
        }

        .tabular {
          font-family: ui-monospace, 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', monospace;
          font-variant-numeric: tabular-nums;
          letter-spacing: -0.02em;
        }
        
        .truncate {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .text-muted { color: var(--text-muted); }

        /* HEADER */
        .admin-header {
          height: 64px;
          border-bottom: 1px solid var(--border);
          background: rgba(4, 5, 7, 0.8);
          backdrop-filter: blur(16px);
          -webkit-backdrop-filter: blur(16px);
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 32px;
          position: sticky;
          top: 0;
          z-index: 100;
        }

        .header-brand {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .brand-logo {
          width: 14px;
          height: 14px;
          background: var(--text-primary);
          border-radius: 2px;
        }

        .brand-name {
          font-weight: 600;
          font-size: 13px;
          letter-spacing: 0.05em;
        }

        .brand-version {
          font-size: 10px;
          color: var(--text-muted);
          padding: 2px 6px;
          background: var(--bg-panel);
          border-radius: 4px;
          border: 1px solid var(--border);
        }

        .header-actions {
          display: flex;
          align-items: center;
          gap: 32px;
        }

        .days-toggle {
          display: flex;
          background: rgba(255, 255, 255, 0.03);
          border: 1px solid var(--border);
          border-radius: 6px;
          padding: 2px;
        }

        .days-toggle button {
          background: transparent;
          border: none;
          color: var(--text-muted);
          font-size: 11px;
          padding: 4px 10px;
          border-radius: 4px;
          cursor: pointer;
          transition: all 0.2s;
        }

        .days-toggle button[data-active="true"] {
          background: var(--border-light);
          color: var(--text-primary);
        }

        .refresh-status {
          font-size: 11px;
          color: var(--text-muted);
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .pulse-dot {
          width: 6px;
          height: 6px;
          background: var(--text-muted);
          border-radius: 50%;
          animation: pulse 2s infinite;
        }

        .action-btn {
          background: transparent;
          border: none;
          color: var(--text-muted);
          font-size: 11px;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          cursor: pointer;
          transition: color 0.2s;
          letter-spacing: 0.05em;
        }
        .action-btn:hover { color: var(--text-primary); }

        /* MAIN AREA */
        .admin-main {
          flex: 1;
          padding: 48px 32px;
          max-width: 1400px;
          margin: 0 auto;
          width: 100%;
        }

        /* LOADING & ERROR */
        .loading-state, .error-state {
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 160px 0;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          font-size: 12px;
          color: var(--text-muted);
          gap: 12px;
          letter-spacing: 0.05em;
        }
        .error-state { color: var(--accent-rose); }
        .spinner {
          width: 14px; height: 14px;
          border: 2px solid var(--border-light);
          border-top-color: var(--text-primary);
          border-radius: 50%;
          animation: spin 1s linear infinite;
        }

        /* ANIMATION UTILS */
        .animate-in {
          animation: fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }

        @keyframes fadeUp {
          from { opacity: 0; transform: translateY(12px); filter: blur(4px); }
          to { opacity: 1; transform: translateY(0); filter: blur(0); }
        }
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
        @keyframes spin {
          to { transform: rotate(360deg); }
        }

        /* DASHBOARD GRID */
        .kpi-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
          gap: 1px;
          margin-bottom: 48px;
          background: var(--border); /* for 1px hairline grid */
          border: 1px solid var(--border);
        }

        .kpi-card {
          background: var(--bg-card);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          padding: 24px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          transition: background-color 0.3s;
        }
        .kpi-card:hover {
          background: var(--bg-hover);
        }

        .kpi-value {
          font-size: 32px;
          font-weight: 400;
          color: var(--text-primary);
          line-height: 1;
          letter-spacing: -0.03em;
        }

        .kpi-label {
          font-size: 11px;
          color: var(--text-secondary);
          text-transform: uppercase;
          letter-spacing: 0.05em;
          font-weight: 500;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
        }

        .kpi-sub {
          font-size: 11px;
          color: var(--text-muted);
        }

        /* TAB NAVIGATION */
        .tab-nav {
          display: flex;
          gap: 32px;
          border-bottom: 1px solid var(--border);
          margin-bottom: 32px;
        }

        .tab-nav button {
          background: transparent;
          border: none;
          padding: 0 0 16px 0;
          font-size: 12px;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          color: var(--text-muted);
          cursor: pointer;
          position: relative;
          transition: color 0.2s;
          letter-spacing: 0.05em;
        }

        .tab-nav button:hover {
          color: var(--text-primary);
        }

        .tab-nav button[data-active="true"] {
          color: var(--text-primary);
        }

        .tab-nav button[data-active="true"]::after {
          content: '';
          position: absolute;
          bottom: -1px;
          left: 0;
          right: 0;
          height: 1px;
          background: var(--text-primary);
        }

        /* SECTIONS & GRID */
        .content-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 32px;
        }
        .col-span-1 { grid-column: span 1; }
        .col-span-2 { grid-column: span 2; }
        .col-span-full { grid-column: span 3; }

        @media (max-width: 1024px) {
          .content-grid { grid-template-columns: 1fr; }
          .col-span-1, .col-span-2, .col-span-full { grid-column: span 1; }
        }

        .section-card {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }

        .section-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }

        .section-title {
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
          letter-spacing: 0.05em;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
        }

        .search-input {
          background: transparent;
          border: none;
          border-bottom: 1px solid var(--border);
          color: var(--text-primary);
          font-size: 11px;
          padding: 4px 0;
          width: 200px;
          outline: none;
          transition: border-color 0.2s;
        }
        .search-input:focus { border-bottom-color: var(--accent-primary); }
        .search-input::placeholder { color: var(--text-muted); }

        /* TABLES */
        .table-wrap {
          width: 100%;
          overflow-x: auto;
          background: rgba(10, 12, 16, 0.4);
          border: 1px solid var(--border);
          border-radius: 8px;
        }

        table {
          width: 100%;
          border-collapse: collapse;
          text-align: left;
        }

        .data-th {
          font-size: 10px;
          font-weight: 500;
          color: var(--text-muted);
          padding: 12px 16px;
          border-bottom: 1px solid var(--border);
          white-space: nowrap;
          background: var(--bg-card);
        }

        .data-td {
          font-size: 13px;
          color: var(--text-secondary);
          padding: 12px 16px;
          border-bottom: 1px solid var(--border);
        }

        .truncate-td {
          max-width: 200px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        tr:hover .data-td { background: rgba(255, 255, 255, 0.02); }
        tr[data-top="true"] .data-td { color: var(--text-primary); }

        .td-primary { font-weight: 500; color: var(--text-primary); font-size: 13px; }
        .td-secondary { font-size: 11px; color: var(--text-muted); margin-top: 2px; }

        .empty-row {
          text-align: center;
          padding: 48px !important;
          color: var(--text-muted);
          font-size: 11px;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
        }

        .clickable-row {
          cursor: pointer;
        }
        
        .error-trace-row td {
          padding: 0 0 16px 0 !important;
          border-bottom: 1px solid var(--border);
        }
        .error-trace-content {
          background: #110808;
          color: var(--accent-rose);
          font-size: 11px;
          padding: 12px;
          border-left: 2px solid var(--accent-rose);
          white-space: pre-wrap;
          word-break: break-all;
        }

        /* BADGES & DOTS */
        .badge {
          display: inline-block;
          padding: 2px 6px;
          border-radius: 4px;
          font-size: 10px;
          background: var(--border);
          color: var(--text-muted);
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          letter-spacing: 0.05em;
        }
        .badge[data-active="true"] {
          background: var(--text-primary);
          color: var(--bg-root);
        }

        .status-badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 10px;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          color: var(--text-muted);
          letter-spacing: 0.05em;
        }
        .status-badge[data-ok="true"] { color: var(--text-secondary); }
        .status-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: var(--accent-rose);
        }
        .status-badge[data-ok="true"] .status-dot { background: var(--accent-emerald); }

        /* CHARTS */
        .chart-empty {
          height: 220px;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 11px;
          font-family: ui-monospace, 'SFMono-Regular', monospace;
          color: var(--text-muted);
          letter-spacing: 0.05em;
          border: 1px dashed var(--border);
          border-radius: 8px;
        }

        .donut-container {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 24px;
          padding: 24px 0;
        }
        
        .donut-svg {
          width: 140px;
          height: 140px;
        }
        
        .donut-slice {
          transition: opacity 0.2s;
        }
        .donut-slice:hover { opacity: 0.8; }

        .donut-legend {
          display: flex;
          flex-direction: column;
          gap: 8px;
          width: 100%;
        }

        .donut-legend-item {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 12px;
        }

        .donut-legend-swatch {
          width: 8px;
          height: 8px;
          border-radius: 2px;
          flex-shrink: 0;
        }

        .donut-legend-label {
          color: var(--text-secondary);
          flex: 1;
        }

        .donut-legend-value {
          color: var(--text-muted);
          font-size: 11px;
        }

        /* PAGINATION */
        .pagination {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding-top: 16px;
          font-size: 11px;
        }
        
        .pagination-info {
          color: var(--text-muted);
        }

        .pagination-controls {
          display: flex;
          gap: 4px;
        }

        .pagination-controls button {
          background: transparent;
          border: none;
          color: var(--text-muted);
          padding: 4px 8px;
          cursor: pointer;
          transition: color 0.2s;
        }
        .pagination-controls button:hover { color: var(--text-primary); }
        .pagination-controls button[data-active="true"] { color: var(--text-primary); font-weight: 600; }
      `}</style>
    </div>
  );
}
