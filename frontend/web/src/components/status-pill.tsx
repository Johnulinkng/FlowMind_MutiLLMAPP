import type { ServiceState } from "@/lib/contracts";

const styles: Record<ServiceState, string> = {
  healthy: "pill healthy",
  degraded: "pill degraded",
  offline: "pill offline",
  unknown: "pill unknown"
};

export function StatusPill({ state }: { state: ServiceState }) {
  return <span className={styles[state]}>{state}</span>;
}
