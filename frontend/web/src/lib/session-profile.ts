export type WorkbenchSessionUser = {
  id: string;
  displayName: string;
  role: string;
  orgId: string;
};

export function isCompleteWorkbenchSessionUser(value: unknown): value is WorkbenchSessionUser {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const user = value as Record<string, unknown>;
  return [user.id, user.displayName, user.role, user.orgId]
    .every((field) => typeof field === "string" && field.trim().length > 0);
}
