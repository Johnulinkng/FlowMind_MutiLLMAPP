"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";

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

function fmt(n: number, dec = 0) { return n.toLocaleString("zh-CN", { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function fmtTime(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function fmtDate(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}
function parseStatusColor(s: string) {
  if (s === "completed") return "#22c55e";
  if (s === "processing") return "#f59e0b";
  if (s === "failed") return "#ef4444";
  return "#64748b";
}

// ─────────────────────────────────────────────────────────────────────────────
// SVG Chart Components
// ─────────────────────────────────────────────────────────────────────────────

function LineChart({ data }: { data: DailyPoint[] }) {
  if (!data || data.length === 0) return <div style={{ color: "#64748b", padding: "32px", textAlign: "center" }}>暂无数据</div>;
  const W = 700, H = 200, PL = 50, PR = 60, PT = 16, PB = 36;
  const gw = W - PL - PR, gh = H - PT - PB;
  const maxReq = Math.max(...data.map(d => d.requestCount), 1);
  const maxTok = Math.max(...data.map(d => d.totalTokens), 1);
  const xs = data.map((_, i) => PL + (i / (data.length - 1)) * gw);
  const reqY = data.map(d => PT + gh - (d.requestCount / maxReq) * gh);
  const tokY = data.map(d => PT + gh - (d.totalTokens / maxTok) * gh);
  const path = (ys: number[]) => ys.map((y, i) => `${i === 0 ? "M" : "L"}${xs[i].toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = (ys: number[]) => `${path(ys)} L${xs[xs.length - 1].toFixed(1)},${(PT + gh).toFixed(1)} L${xs[0].toFixed(1)},${(PT + gh).toFixed(1)} Z`;
  const ticks = 5;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      <defs>
        <linearGradient id="reqGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6366f1" stopOpacity="0.25" /><stop offset="100%" stopColor="#6366f1" stopOpacity="0" /></linearGradient>
        <linearGradient id="tokGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#22d3ee" stopOpacity="0.2" /><stop offset="100%" stopColor="#22d3ee" stopOpacity="0" /></linearGradient>
      </defs>
      {Array.from({ length: ticks }, (_, i) => {
        const y = PT + (gh / (ticks - 1)) * i;
        return <line key={i} x1={PL} x2={W - PR} y1={y} y2={y} stroke="#1e293b" strokeWidth="1" />;
      })}
      <path d={area(reqY)} fill="url(#reqGrad)" />
      <path d={area(tokY)} fill="url(#tokGrad)" />
      <path d={path(reqY)} fill="none" stroke="#6366f1" strokeWidth="2.5" strokeLinejoin="round" />
      <path d={path(tokY)} fill="none" stroke="#22d3ee" strokeWidth="2" strokeLinejoin="round" strokeDasharray="6,3" />
      {data.filter((_, i) => i % Math.max(1, Math.floor(data.length / 7)) === 0 || i === data.length - 1).map((d, j, arr) => {
        const origIdx = data.indexOf(d);
        return <text key={j} x={xs[origIdx]} y={H - 8} textAnchor="middle" fill="#64748b" fontSize="11">{d.label}</text>;
      })}
      {Array.from({ length: ticks }, (_, i) => {
        const v = Math.round((maxReq / (ticks - 1)) * (ticks - 1 - i));
        const y = PT + (gh / (ticks - 1)) * i;
        return <text key={i} x={PL - 6} y={y + 4} textAnchor="end" fill="#64748b" fontSize="10">{v}</text>;
      })}
      {Array.from({ length: ticks }, (_, i) => {
        const v = Math.round((maxTok / (ticks - 1)) * (ticks - 1 - i));
        const y = PT + (gh / (ticks - 1)) * i;
        return <text key={i} x={W - PR + 6} y={y + 4} textAnchor="start" fill="#22d3ee" fontSize="10">{v > 9999 ? `${(v / 1000).toFixed(0)}k` : v}</text>;
      })}
      <circle cx={14} cy={PT} r={5} fill="#6366f1" /><text x={24} y={PT + 5} fill="#a5b4fc" fontSize="11">请求数</text>
      <circle cx={90} cy={PT} r={5} fill="#22d3ee" /><text x={100} y={PT + 5} fill="#67e8f9" fontSize="11">Token</text>
    </svg>
  );
}

function BarChart({ data }: { data: HourlyPoint[] }) {
  if (!data || data.length === 0) return null;
  const W = 700, H = 160, PL = 36, PR = 16, PT = 12, PB = 32;
  const gw = W - PL - PR, gh = H - PT - PB;
  const barW = gw / data.length;
  const maxReq = Math.max(...data.map(d => d.requestCount), 1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      {data.map((d, i) => {
        const bh = (d.requestCount / maxReq) * gh;
        const x = PL + i * barW + barW * 0.1;
        const y = PT + gh - bh;
        const bw = barW * 0.8;
        const heat = d.requestCount / maxReq;
        const color = `hsl(${240 - heat * 90}, 70%, ${50 + heat * 15}%)`;
        return (
          <g key={i}>
            <rect x={x} y={y} width={bw} height={bh} rx="3" fill={color} opacity="0.85" />
            {(i % 4 === 0 || i === 23) && <text x={x + bw / 2} y={H - 8} textAnchor="middle" fill="#64748b" fontSize="9">{d.label}</text>}
          </g>
        );
      })}
    </svg>
  );
}

const PIE_COLORS = ["#6366f1", "#22d3ee", "#f59e0b", "#10b981", "#f43f5e", "#a78bfa", "#34d399", "#fb923c"];

function DonutChart({ items }: { items: { label: string; value: number }[] }) {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total === 0) return <div style={{ color: "#64748b", padding: "16px", textAlign: "center" }}>暂无数据</div>;
  const R = 60, CX = 80, CY = 80, r = 36;
  let angle = -Math.PI / 2;
  const slices = items.map((item, idx) => {
    const pct = item.value / total;
    const startAngle = angle;
    angle += pct * 2 * Math.PI;
    const endAngle = angle;
    const x1 = CX + R * Math.cos(startAngle), y1 = CY + R * Math.sin(startAngle);
    const x2 = CX + R * Math.cos(endAngle), y2 = CY + R * Math.sin(endAngle);
    const xi1 = CX + r * Math.cos(startAngle), yi1 = CY + r * Math.sin(startAngle);
    const xi2 = CX + r * Math.cos(endAngle), yi2 = CY + r * Math.sin(endAngle);
    const largeArc = pct > 0.5 ? 1 : 0;
    const d = `M${xi1},${yi1} A${r},${r} 0 ${largeArc} 1 ${xi2},${yi2} L${x2},${y2} A${R},${R} 0 ${largeArc} 0 ${x1},${y1} Z`;
    return { d, color: PIE_COLORS[idx % PIE_COLORS.length], pct, label: item.label, value: item.value };
  });
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "24px" }}>
      <svg viewBox="0 0 160 160" style={{ width: "160px", flexShrink: 0 }}>
        {slices.map((s, i) => <path key={i} d={s.d} fill={s.color} opacity="0.9" />)}
        <text x={CX} y={CY - 6} textAnchor="middle" fill="#e2e8f0" fontSize="13" fontWeight="600">{total}</text>
        <text x={CX} y={CY + 12} textAnchor="middle" fill="#94a3b8" fontSize="10">请求</text>
      </svg>
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 }}>
        {slices.slice(0, 6).map((s, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
            <span style={{ width: 10, height: 10, borderRadius: "2px", background: s.color, flexShrink: 0 }} />
            <span style={{ color: "#cbd5e1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{s.label}</span>
            <span style={{ color: "#94a3b8", flexShrink: 0 }}>{(s.pct * 100).toFixed(0)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// KPI Card
// ─────────────────────────────────────────────────────────────────────────────

function KpiCard({ label, value, sub, accent = "#6366f1", icon }: { label: string; value: string; sub?: string; accent?: string; icon: string }) {
  return (
    <div style={{
      background: "linear-gradient(135deg, #0f172a 0%, #1e293b 100%)",
      border: "1px solid #1e293b",
      borderRadius: "16px",
      padding: "20px 24px",
      position: "relative",
      overflow: "hidden",
      transition: "border-color 0.2s",
    }}
      onMouseEnter={e => (e.currentTarget.style.borderColor = accent)}
      onMouseLeave={e => (e.currentTarget.style.borderColor = "#1e293b")}
    >
      <div style={{ position: "absolute", top: 0, right: 0, width: "80px", height: "80px", background: `radial-gradient(circle at 80% 20%, ${accent}22 0%, transparent 70%)` }} />
      <div style={{ fontSize: "22px", marginBottom: "8px" }}>{icon}</div>
      <div style={{ fontSize: "26px", fontWeight: 700, color: "#f1f5f9", letterSpacing: "-0.5px", fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "4px" }}>{label}</div>
      {sub && <div style={{ fontSize: "11px", color: accent, marginTop: "6px", fontWeight: 500 }}>{sub}</div>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Section wrapper
// ─────────────────────────────────────────────────────────────────────────────

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: "16px", overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 24px", borderBottom: "1px solid #1e293b" }}>
        <span style={{ fontSize: "14px", fontWeight: 600, color: "#e2e8f0" }}>{title}</span>
        {action}
      </div>
      <div style={{ padding: "20px 24px" }}>{children}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Table helpers
// ─────────────────────────────────────────────────────────────────────────────

function Th({ children, align = "left" }: { children: React.ReactNode; align?: string }) {
  return <th style={{ padding: "10px 12px", fontSize: "11px", fontWeight: 600, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.05em", textAlign: align as any, whiteSpace: "nowrap", background: "#0a1628", position: "sticky", top: 0, zIndex: 1 }}>{children}</th>;
}
function Td({ children, align = "left", mono = false }: { children: React.ReactNode; align?: string; mono?: boolean }) {
  return <td style={{ padding: "10px 12px", fontSize: "13px", color: "#cbd5e1", textAlign: align as any, fontFamily: mono ? "monospace" : undefined }}>{children}</td>;
}
function StatusBadge({ ok }: { ok: boolean }) {
  return <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: 600, background: ok ? "#052e16" : "#2d0a0a", color: ok ? "#22c55e" : "#ef4444" }}>{ok ? "✓ 成功" : "✗ 失败"}</span>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pagination
// ─────────────────────────────────────────────────────────────────────────────

function Pagination({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / limit);
  if (pages <= 1) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", justifyContent: "flex-end", paddingTop: "16px" }}>
      <span style={{ fontSize: "12px", color: "#64748b" }}>共 {total} 条</span>
      {page > 1 && <button onClick={() => onPage(page - 1)} style={pageBtnStyle}>‹</button>}
      {Array.from({ length: Math.min(pages, 7) }, (_, i) => {
        const p = pages <= 7 ? i + 1 : page <= 4 ? i + 1 : page + i - 3;
        if (p < 1 || p > pages) return null;
        return <button key={p} onClick={() => onPage(p)} style={{ ...pageBtnStyle, background: p === page ? "#6366f1" : "#1e293b", color: p === page ? "#fff" : "#94a3b8" }}>{p}</button>;
      })}
      {page < pages && <button onClick={() => onPage(page + 1)} style={pageBtnStyle}>›</button>}
    </div>
  );
}
const pageBtnStyle: React.CSSProperties = { padding: "4px 10px", borderRadius: "6px", border: "1px solid #334155", background: "#1e293b", color: "#94a3b8", cursor: "pointer", fontSize: "13px" };

// ─────────────────────────────────────────────────────────────────────────────
// Main page
// ─────────────────────────────────────────────────────────────────────────────

const DAYS_OPTIONS = [7, 30, 90];
const TABS = ["概览", "用户排行", "最近请求", "文件列表", "用户管理"] as const;
type Tab = typeof TABS[number];

export default function AdminPage() {
  const router = useRouter();
  const [days, setDays] = useState(30);
  const [tab, setTab] = useState<Tab>("概览");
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
      setError(e.message || "加载失败");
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
  }, [fetchOverview]);

  useEffect(() => { if (tab === "文件列表") fetchFiles(filePage); }, [tab, filePage, fetchFiles]);
  useEffect(() => { if (tab === "用户管理") fetchUsers(userPage, userSearch); }, [tab, userPage, userSearch, fetchUsers]);

  const s = overview?.summary;

  return (
    <div style={{ minHeight: "100vh", background: "#060d1a", fontFamily: "'Inter', 'Noto Sans SC', system-ui, sans-serif", color: "#e2e8f0" }}>
      {/* Navbar */}
      <header style={{ background: "#0a1628", borderBottom: "1px solid #1e293b", padding: "0 32px", height: "60px", display: "flex", alignItems: "center", justifyContent: "space-between", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div style={{ width: "32px", height: "32px", borderRadius: "8px", background: "linear-gradient(135deg, #6366f1, #22d3ee)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "16px" }}>⚡</div>
          <span style={{ fontWeight: 700, fontSize: "15px", letterSpacing: "-0.3px" }}>FlowMind <span style={{ color: "#6366f1" }}>管理后台</span></span>
          <span style={{ padding: "2px 8px", background: "#1e293b", borderRadius: "6px", fontSize: "11px", color: "#f59e0b", fontWeight: 600 }}>ADMIN</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          {/* Days selector */}
          <div style={{ display: "flex", gap: "4px" }}>
            {DAYS_OPTIONS.map(d => (
              <button key={d} onClick={() => setDays(d)}
                style={{ padding: "5px 12px", borderRadius: "8px", border: "1px solid", borderColor: days === d ? "#6366f1" : "#334155", background: days === d ? "#312e81" : "transparent", color: days === d ? "#a5b4fc" : "#64748b", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
                {d}天
              </button>
            ))}
          </div>
          {/* Refresh countdown */}
          <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#64748b" }}>
            <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "#22c55e", display: "inline-block", animation: "pulse 2s infinite" }} />
            {countdown}s 刷新
          </div>
          <button
            onClick={async () => { await fetch("/api/auth/logout", { method: "POST", credentials: "include" }); router.replace("/login"); }}
            style={{ padding: "6px 14px", borderRadius: "8px", border: "1px solid #334155", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: "12px" }}>
            退出
          </button>
        </div>
      </header>

      <main style={{ maxWidth: "1400px", margin: "0 auto", padding: "32px 24px" }}>
        {loading && (
          <div style={{ textAlign: "center", padding: "80px", color: "#64748b" }}>
            <div style={{ fontSize: "32px", marginBottom: "12px" }}>⚡</div>
            <div>加载数据中...</div>
          </div>
        )}
        {error && (
          <div style={{ padding: "20px", background: "#2d0a0a", border: "1px solid #7f1d1d", borderRadius: "12px", color: "#f87171", marginBottom: "24px" }}>
            ⚠️ 数据加载失败: {error}
          </div>
        )}

        {!loading && overview && (
          <>
            {/* KPI Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "16px", marginBottom: "24px" }}>
              <KpiCard label="注册用户" value={fmt(s!.userCount)} sub={`${s!.activeUsers} 人活跃`} icon="👥" accent="#6366f1" />
              <KpiCard label="请求总量" value={fmt(s!.requestCount)} sub={`成功率 ${s!.successRate}%`} icon="⚡" accent="#22d3ee" />
              <KpiCard label="成功 / 失败" value={`${fmt(s!.successCount)} / ${fmt(s!.failureCount)}`} icon="✅" accent="#22c55e" />
              <KpiCard label="Token 消耗" value={s!.totalTokens > 1e6 ? `${(s!.totalTokens / 1e6).toFixed(2)}M` : fmt(s!.totalTokens)} icon="🧮" accent="#f59e0b" />
              <KpiCard label="平均 TPM" value={fmt(s!.avgTpm)} sub="每分钟 Token" icon="⏱️" accent="#a78bfa" />
              <KpiCard label="平均响应" value={`${(s!.averageDurationMs / 1000).toFixed(1)}s`} icon="🚀" accent="#34d399" />
              <KpiCard label="累计费用" value={`$${s!.responseCost.toFixed(4)}`} icon="💰" accent="#fb923c" />
              <KpiCard label="文件 / 案件" value={`${fmt(s!.docCount)} / ${fmt(s!.caseCount)}`} sub={`会话 ${fmt(s!.sessionCount)}`} icon="📁" accent="#f472b6" />
            </div>

            {/* Tabs */}
            <div style={{ display: "flex", gap: "2px", marginBottom: "24px", background: "#0a1628", padding: "4px", borderRadius: "12px", width: "fit-content" }}>
              {TABS.map(t => (
                <button key={t} onClick={() => setTab(t)}
                  style={{ padding: "8px 18px", borderRadius: "8px", border: "none", background: tab === t ? "#1e293b" : "transparent", color: tab === t ? "#e2e8f0" : "#64748b", cursor: "pointer", fontSize: "13px", fontWeight: tab === t ? 600 : 400, transition: "all 0.15s" }}>
                  {t}
                </button>
              ))}
            </div>

            {/* ── 概览 ─────────────────────────────────────────────────── */}
            {tab === "概览" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
                <Section title={`请求趋势 · 近 ${days} 天`}>
                  <LineChart data={overview.daily} />
                  <div style={{ display: "flex", gap: "24px", marginTop: "12px", fontSize: "12px", color: "#64748b" }}>
                    <span>▪ <span style={{ color: "#a5b4fc" }}>实线</span> = 请求数（左轴）</span>
                    <span>▪ <span style={{ color: "#67e8f9" }}>虚线</span> = Token（右轴）</span>
                  </div>
                </Section>
                <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "20px" }}>
                  <Section title="24 小时调用分布">
                    <BarChart data={overview.hourly} />
                  </Section>
                  <Section title="模型调用分布">
                    <DonutChart items={overview.modelMix.slice(0, 8).map(m => ({ label: m.label, value: m.count }))} />
                  </Section>
                </div>
                {/* Recent users + docs quick view */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "20px" }}>
                  <Section title="最近注册用户">
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead><tr><Th>用户</Th><Th>手机/邮箱</Th><Th align="right">请求数</Th><Th>注册时间</Th></tr></thead>
                        <tbody>
                          {overview.recentUsers.map(u => (
                            <tr key={u.id} style={{ borderTop: "1px solid #1e293b" }}>
                              <Td><div style={{ fontWeight: 500, color: "#e2e8f0" }}>{u.displayName}</div><div style={{ fontSize: "11px", color: "#475569" }}>{u.role}</div></Td>
                              <Td mono>{u.phone || u.email || "—"}</Td>
                              <Td align="right">{u.requestCount}</Td>
                              <Td>{fmtDate(u.createdAt)}</Td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Section>
                  <Section title="最近上传文件">
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead><tr><Th>文件名</Th><Th>大小</Th><Th>状态</Th><Th>时间</Th></tr></thead>
                        <tbody>
                          {overview.recentDocs.slice(0, 10).map(d => (
                            <tr key={d.id} style={{ borderTop: "1px solid #1e293b" }}>
                              <Td><div style={{ maxWidth: "180px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={d.filename}>{d.filename}</div></Td>
                              <Td>{fmtSize(d.sizeBytes)}</Td>
                              <Td><span style={{ color: parseStatusColor(d.parseStatus), fontSize: "12px", fontWeight: 600 }}>{d.parseStatus}</span></Td>
                              <Td>{fmtTime(d.uploadedAt)}</Td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Section>
                </div>
              </div>
            )}

            {/* ── 用户排行 ──────────────────────────────────────────────── */}
            {tab === "用户排行" && (
              <Section title="用户使用排行榜">
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr>
                        <Th>#</Th><Th>用户</Th><Th>标识</Th><Th align="right">请求数</Th><Th align="right">Token</Th>
                        <Th align="right">费用($)</Th><Th align="right">成功率</Th><Th align="right">平均耗时</Th><Th>最后活跃</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.userLeaderboard.map((u, i) => (
                        <tr key={u.userId} style={{ borderTop: "1px solid #1e293b", background: i === 0 ? "#1a1730" : undefined }}>
                          <Td><span style={{ color: i < 3 ? ["#fbbf24", "#94a3b8", "#cd7c3a"][i] : "#475569", fontWeight: 700 }}>{i + 1}</span></Td>
                          <Td>
                            <div style={{ fontWeight: 500, color: "#e2e8f0" }}>{u.displayName}</div>
                            <div style={{ fontSize: "11px", color: "#475569" }}>{u.role}</div>
                          </Td>
                          <Td mono style={{ fontSize: "12px", color: "#64748b", maxWidth: "140px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.identifier}</Td>
                          <Td align="right"><span style={{ color: "#a5b4fc", fontWeight: 600 }}>{fmt(u.requestCount)}</span></Td>
                          <Td align="right">{fmt(u.totalTokens)}</Td>
                          <Td align="right">${u.responseCost.toFixed(4)}</Td>
                          <Td align="right"><span style={{ color: u.successRate >= 90 ? "#22c55e" : u.successRate >= 70 ? "#f59e0b" : "#ef4444" }}>{u.successRate}%</span></Td>
                          <Td align="right">{(u.averageDurationMs / 1000).toFixed(1)}s</Td>
                          <Td>{fmtTime(u.lastSeen)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}

            {/* ── 最近请求 ──────────────────────────────────────────────── */}
            {tab === "最近请求" && (
              <Section title="最近 20 条请求">
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr><Th>时间</Th><Th>用户</Th><Th>模型</Th><Th align="right">Token</Th><Th align="right">耗时</Th><Th>状态</Th><Th>Prompt 预览</Th></tr>
                    </thead>
                    <tbody>
                      {overview.recent.map(r => (
                        <>
                          <tr key={r.id} style={{ borderTop: "1px solid #1e293b", cursor: r.error ? "pointer" : undefined }} onClick={() => setExpandedReq(expandedReq === r.id ? null : r.id)}>
                            <Td mono style={{ fontSize: "11px", whiteSpace: "nowrap" }}>{fmtTime(r.createdAt)}</Td>
                            <Td><div style={{ fontSize: "12px", maxWidth: "100px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.userName}</div></Td>
                            <Td><div style={{ fontSize: "12px", maxWidth: "120px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.modelLabel}</div></Td>
                            <Td align="right">{fmt(r.totalTokens)}</Td>
                            <Td align="right">{(r.durationMs / 1000).toFixed(1)}s</Td>
                            <Td><StatusBadge ok={r.success} /></Td>
                            <Td><div style={{ maxWidth: "260px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#94a3b8", fontSize: "12px" }}>{r.promptPreview}</div></Td>
                          </tr>
                          {expandedReq === r.id && r.error && (
                            <tr key={`${r.id}-err`} style={{ background: "#1a0a0a" }}>
                              <td colSpan={7} style={{ padding: "10px 12px" }}>
                                <pre style={{ fontSize: "11px", color: "#f87171", margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{r.error}</pre>
                              </td>
                            </tr>
                          )}
                        </>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}

            {/* ── 文件列表 ──────────────────────────────────────────────── */}
            {tab === "文件列表" && (
              <Section title={`文件管理 · 共 ${files?.total ?? "..."} 条`}>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr><Th>文件名</Th><Th>类型</Th><Th align="right">大小</Th><Th>解析状态</Th><Th>上传时间</Th><Th>上传者</Th></tr>
                    </thead>
                    <tbody>
                      {files?.files.map(f => (
                        <tr key={f.id} style={{ borderTop: "1px solid #1e293b" }}>
                          <Td><div style={{ maxWidth: "260px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={f.filename}>{f.filename}</div></Td>
                          <Td><span style={{ fontSize: "11px", padding: "2px 6px", borderRadius: "4px", background: "#1e293b", color: "#94a3b8" }}>{f.type || f.mimeType.split("/")[1]}</span></Td>
                          <Td align="right">{fmtSize(f.sizeBytes)}</Td>
                          <Td><span style={{ color: parseStatusColor(f.parseStatus), fontSize: "12px", fontWeight: 600 }}>{f.parseStatus}</span></Td>
                          <Td>{fmtTime(f.uploadedAt)}</Td>
                          <Td mono style={{ fontSize: "11px", color: "#64748b" }}>{f.lawyerId.slice(-8)}</Td>
                        </tr>
                      ))}
                      {!files?.files?.length && <tr><td colSpan={6} style={{ textAlign: "center", padding: "40px", color: "#475569" }}>加载中...</td></tr>}
                    </tbody>
                  </table>
                </div>
                {files && <Pagination page={files.page} total={files.total} limit={20} onPage={p => setFilePage(p)} />}
              </Section>
            )}

            {/* ── 用户管理 ──────────────────────────────────────────────── */}
            {tab === "用户管理" && (
              <Section
                title={`用户管理 · 共 ${users?.total ?? "..."} 条`}
                action={
                  <input
                    value={userSearch}
                    onChange={e => { setUserSearch(e.target.value); setUserPage(1); }}
                    placeholder="搜索手机 / 邮箱 / 昵称..."
                    style={{ padding: "6px 12px", borderRadius: "8px", border: "1px solid #334155", background: "#1e293b", color: "#e2e8f0", fontSize: "12px", width: "220px", outline: "none" }}
                  />
                }
              >
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr><Th>昵称</Th><Th>手机/邮箱</Th><Th>角色</Th><Th align="right">请求数</Th><Th align="right">Token</Th><Th align="right">费用($)</Th><Th>注册时间</Th><Th>最后登录</Th></tr>
                    </thead>
                    <tbody>
                      {users?.users.map(u => (
                        <tr key={u.id} style={{ borderTop: "1px solid #1e293b" }}>
                          <Td><span style={{ fontWeight: 500, color: "#e2e8f0" }}>{u.displayName}</span></Td>
                          <Td mono style={{ fontSize: "12px" }}>{u.phone || u.email || "—"}</Td>
                          <Td><span style={{ padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: 600, background: u.role === "admin" ? "#1e1b4b" : "#1e293b", color: u.role === "admin" ? "#a5b4fc" : "#64748b" }}>{u.role}</span></Td>
                          <Td align="right">{fmt(u.requestCount)}</Td>
                          <Td align="right">{fmt(u.totalTokens)}</Td>
                          <Td align="right">${u.responseCost.toFixed(4)}</Td>
                          <Td>{fmtDate(u.createdAt)}</Td>
                          <Td>{fmtTime(u.lastLoginAt)}</Td>
                        </tr>
                      ))}
                      {!users?.users?.length && <tr><td colSpan={8} style={{ textAlign: "center", padding: "40px", color: "#475569" }}>加载中...</td></tr>}
                    </tbody>
                  </table>
                </div>
                {users && <Pagination page={users.page} total={users.total} limit={20} onPage={p => setUserPage(p)} />}
              </Section>
            )}
          </>
        )}
      </main>

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        * { box-sizing: border-box; }
        body { margin: 0; }
        button { font-family: inherit; }
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-track { background: #0a1628; }
        ::-webkit-scrollbar-thumb { background: #1e293b; border-radius: 3px; }
        tr:hover > td { background: rgba(99,102,241,0.04); }
      `}</style>
    </div>
  );
}
