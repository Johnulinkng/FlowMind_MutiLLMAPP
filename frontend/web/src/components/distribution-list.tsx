type DistributionListItem = {
  id: string;
  label: string;
  value: string;
  meta?: string;
  note?: string;
  ratio?: number;
};

type DistributionListProps = {
  title: string;
  eyebrow?: string;
  items: DistributionListItem[];
  emptyLabel: string;
};

export function DistributionList({ title, eyebrow, items, emptyLabel }: DistributionListProps) {
  return (
    <section className="distribution-section">
      <div className="section-heading compact">
        <div>
          {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
          <h2>{title}</h2>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="empty-state">{emptyLabel}</p>
      ) : (
        <div className="distribution-list">
          {items.map((item) => (
            <article key={item.id} className="distribution-card">
              <div className="distribution-head">
                <div>
                  <strong>{item.label}</strong>
                  {item.meta ? <span>{item.meta}</span> : null}
                </div>
                <strong>{item.value}</strong>
              </div>

              {typeof item.ratio === "number" ? (
                <div className="distribution-track" aria-hidden="true">
                  <span style={{ width: `${Math.max(4, Math.min(100, item.ratio * 100))}%` }} />
                </div>
              ) : null}

              {item.note ? <p>{item.note}</p> : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
