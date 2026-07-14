export type SessionWithActivity = {
  id: string;
  isActive?: boolean;
};

/**
 * The API process owns the live SSE streams, so its active-session endpoint is
 * authoritative when available. MongoDB activity rows are only concurrency
 * leases and may briefly outlive a restarted API process.
 */
export function reconcileSessionActivity<T extends SessionWithActivity>(
  sessions: T[],
  activeSessionIds: string[] | null,
): T[] {
  if (activeSessionIds === null) return sessions;
  const activeIds = new Set(activeSessionIds);
  return sessions.map((session) => ({
    ...session,
    isActive: activeIds.has(session.id),
  }));
}
