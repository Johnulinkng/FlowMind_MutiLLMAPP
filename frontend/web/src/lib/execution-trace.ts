const SUBSTANTIVE_STAGES = new Set(["file_parsing", "translation", "oa_planning"]);
const ATTENTION_STATUSES = new Set(["retryable", "degraded", "failed", "review_required", "cancelled"]);

export function shouldShowDetailedTrace(input: {
  stages: string[];
  toolCount: number;
  taskStatus?: string | null;
}): boolean {
  if (input.toolCount > 0) return true;
  if (input.taskStatus && ATTENTION_STATUSES.has(input.taskStatus)) return true;
  return input.stages.some((stage) => SUBSTANTIVE_STAGES.has(stage));
}
