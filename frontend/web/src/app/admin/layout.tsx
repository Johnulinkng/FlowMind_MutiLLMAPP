import type { ReactNode } from "react";

export const metadata = {
  title: "FlowMind 管理后台",
  description: "FlowMind Admin Dashboard — internal operations panel",
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
