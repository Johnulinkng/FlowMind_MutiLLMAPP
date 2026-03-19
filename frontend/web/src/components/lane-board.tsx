import type { ServiceState } from "@/lib/contracts";

import { StatusPill } from "./status-pill";

type LaneBoardItem = {
  id: string;
  eyebrow: string;
  title: string;
  owner: string;
  detail: string;
  sourceLabel: string;
  sourceDetail: string;
  tone?: ServiceState | "accent" | "neutral";
  statusLabel?: string;
};

type LaneBoardProps = {
  items: LaneBoardItem[];
};

export function LaneBoard({ items }: LaneBoardProps) {
  return (
    <div className="lane-board">
      {items.map((item) => (
        <article key={item.id} className="lane-card">
          <div className="lane-head">
            <div>
              <p className="eyebrow">{item.eyebrow}</p>
              <h3>{item.title}</h3>
            </div>
            {item.statusLabel ? <StatusPill label={item.statusLabel} tone={item.tone} /> : null}
          </div>

          <p className="lane-owner">{item.owner}</p>
          <p>{item.detail}</p>

          <div className="lane-source">
            <strong>{item.sourceLabel}</strong>
            <span>{item.sourceDetail}</span>
          </div>
        </article>
      ))}
    </div>
  );
}
