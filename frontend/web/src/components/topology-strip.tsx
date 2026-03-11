import type { ServiceState } from "@/lib/contracts";

import { StatusPill } from "./status-pill";

type TopologyItem = {
  id: string;
  eyebrow?: string;
  title: string;
  detail: string;
  tone?: ServiceState | "accent" | "neutral";
  statusLabel?: string;
};

type TopologyStripProps = {
  items: TopologyItem[];
  compact?: boolean;
};

export function TopologyStrip({ items, compact = false }: TopologyStripProps) {
  return (
    <div className={compact ? "topology-strip compact" : "topology-strip"}>
      {items.map((item) => (
        <article key={item.id} className="topology-node">
          <div className="topology-head">
            <div>
              {item.eyebrow ? <p className="eyebrow">{item.eyebrow}</p> : null}
              <h3>{item.title}</h3>
            </div>
            {item.statusLabel ? <StatusPill label={item.statusLabel} tone={item.tone} /> : null}
          </div>
          <p>{item.detail}</p>
        </article>
      ))}
    </div>
  );
}
