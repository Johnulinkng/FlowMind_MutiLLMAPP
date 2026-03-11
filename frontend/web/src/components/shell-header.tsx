"use client";

import Link from "next/link";
import type { UserProfile } from "@/lib/contracts";

type ShellHeaderProps = {
  current: "login" | "workbench" | "admin";
  title: string;
  subtitle: string;
  user?: UserProfile | null;
  onLogout?: () => void;
};

export function ShellHeader({ current, title, subtitle, user, onLogout }: ShellHeaderProps) {
  return (
    <header className="shell-header panel">
      <div className="shell-brand">
        <p className="eyebrow">FlowMind Control Plane</p>
        <h1>{title}</h1>
        <p className="shell-subtitle">{subtitle}</p>
      </div>

      <div className="shell-actions">
        <nav className="shell-nav">
          <Link href="/login" className={current === "login" ? "nav-link active" : "nav-link"}>
            Login
          </Link>
          <Link
            href="/workbench"
            className={current === "workbench" ? "nav-link active" : "nav-link"}
          >
            Workbench
          </Link>
          <Link href="/admin" className={current === "admin" ? "nav-link active" : "nav-link"}>
            Admin
          </Link>
        </nav>

        <div className="identity-card">
          <strong>{user?.displayName || "Visitor"}</strong>
          <span>{user ? `${user.role} · ${user.email || user.phone || user.id}` : "Not signed in"}</span>
          {user && onLogout ? (
            <button type="button" className="ghost-button" onClick={onLogout}>
              Sign out
            </button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
