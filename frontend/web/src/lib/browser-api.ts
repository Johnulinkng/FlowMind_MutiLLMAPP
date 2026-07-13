"use client";

import type {
  AdminDashboard,
  AppMeta,
  ChatRequest,
  ChatResponse,
  HealthSnapshot,
  LlmModel,
  SessionPayload,
  UserDashboard,
  UserInspector
} from "./contracts";
import { withAppBasePath } from "./app-paths";

type ApiOptions = {
  method?: "GET" | "POST";
  body?: unknown;
};

async function request<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method || "GET",
    credentials: "include",
    headers: options.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store"
  });

  // JWT invalid / expired / secret rotated — silently redirect to login
  // so users never need to manually clear cookies
  if (response.status === 401) {
    const loginPath = withAppBasePath("/login");
    const isLoginPage = window.location.pathname.startsWith(loginPath);
    if (!isLoginPage) {
      window.location.href = loginPath;
    }
    // Return a never-resolving promise so callers don't blow up mid-render
    return new Promise(() => { }) as Promise<T>;
  }

  const text = await response.text();
  const json = text ? JSON.parse(text) : {};

  if (!response.ok) {
    throw new Error(json.error || `Request failed for ${path}`);
  }

  return json as T;
}


export function getAppMeta() {
  return request<AppMeta>("/api/meta");
}

export function getSession() {
  return request<SessionPayload>("/api/session");
}

export async function login(payload: { identifier: string; password: string }) {
  return request<{ ok: boolean }>("/api/auth/login", {
    method: "POST",
    body: payload
  });
}

export async function register(payload: {
  displayName: string;
  identifier: string;
  password: string;
}) {
  return request<{ ok: boolean; message: string }>("/api/auth/register", {
    method: "POST",
    body: payload
  });
}

export async function logout() {
  return request<{ ok: boolean }>("/api/auth/logout", {
    method: "POST"
  });
}

export async function getModels() {
  const payload = await request<{ models: LlmModel[] }>("/api/models");
  return payload.models;
}

export function getHealth() {
  return request<HealthSnapshot>("/api/health");
}

export function getMyDashboard(days = 14) {
  return request<UserDashboard>(`/api/me/dashboard?days=${days}`);
}

export function getAdminDashboard(days = 30) {
  return request<AdminDashboard>(`/api/admin/dashboard?days=${days}`);
}

export function getUserInspector(userId: string, days = 30) {
  return request<UserInspector>(`/api/admin/users/${encodeURIComponent(userId)}?days=${days}`);
}

export function sendChat(payload: ChatRequest) {
  return request<ChatResponse>("/api/chat", {
    method: "POST",
    body: payload
  });
}

export function getLegalSessions() {
  return request<any[]>("/api/v1/sessions");
}

export function getLegalMessages(sessionId: string) {
  return request<any[]>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`);
}
