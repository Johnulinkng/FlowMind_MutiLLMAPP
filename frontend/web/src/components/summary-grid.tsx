type SummaryGridProps = {
  items: Array<{
    label: string;
    value: string;
    note?: string;
  }>;
};

export function SummaryGrid({ items }: SummaryGridProps) {
  return (
    <div className="summary-grid">
      {items.map((item) => (
        <article key={item.label} className="metric-card">
          <span>{item.label}</span>
          <strong>{item.value}</strong>
          {item.note ? <p>{item.note}</p> : null}
        </article>
      ))}
    </div>
  );
}
