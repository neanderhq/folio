const WRITE_WINDOW_MS = 60_000;
const MAX_WRITES_PER_WINDOW = 60;
const writeWindows = new Map<string, { expiresAt: number; count: number }>();

export class CrmWriteBudgetError extends Error {
  readonly status = 429;

  constructor(public readonly retryAfter: number) {
    super(`Too many changes to the workspace. Try again in ${retryAfter} seconds.`);
  }
}

export function checkCrmWriteBudget(workspaceId: string, now = performance.now(), cost = 1) {
  // Windows are inserted in expiry order using the monotonic clock.
  for (const [key, window] of writeWindows) {
    if (window.expiresAt > now) break;
    writeWindows.delete(key);
  }

  // Normalize the validated UUID because PostgreSQL accepts equivalent spellings.
  const key = workspaceId.replaceAll('-', '').toLowerCase();
  const window = writeWindows.get(key);
  if (!window) {
    writeWindows.set(key, { expiresAt: now + WRITE_WINDOW_MS, count: cost });
    return;
  }
  if (window.count + cost > MAX_WRITES_PER_WINDOW) {
    throw new CrmWriteBudgetError(Math.ceil((window.expiresAt - now) / 1000));
  }
  window.count += cost;
}
