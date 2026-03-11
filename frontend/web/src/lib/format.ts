export function formatNumber(value: number | string | undefined) {
  return new Intl.NumberFormat("en-US").format(Number(value || 0));
}

export function formatCost(value: number | string | undefined) {
  return `$${Number(value || 0).toFixed(4)}`;
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes()
  ).padStart(2, "0")}`;
}

export function truncateText(value: string | undefined, length = 120) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length <= length) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, length - 3))}...`;
}
