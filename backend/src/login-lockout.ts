/**
 * Per-account login lockout with a sliding failure window.
 *
 * Bug fixed (2026-12-16 deep audit): the failure count never reset when a
 * lock expired, so after the first 5 failures the account stayed locked
 * forever (every later attempt saw count >= 5 and was rejected before the
 * password was even checked, and successful logins that would clear the
 * count could never happen).
 *
 * Semantics now:
 * - Failures are counted inside a window (default 15 min from the first
 *   failure in the window). Failures older than the window no longer count.
 * - Reaching MAX failures locks until windowStart + lockoutMs; once that
 *   moment passes the whole entry is discarded, so the account gets a fresh
 *   set of attempts.
 * - A successful login clears the entry (caller invokes clear()).
 */
export interface LoginLockoutOptions {
  maxFailures?: number;
  lockoutMs?: number;
  windowMs?: number;
}

interface LoginFailureEntry {
  count: number;
  windowStart: number;
  lockedUntil: number;
}

export class LoginLockout {
  private readonly maxFailures: number;
  private readonly lockoutMs: number;
  private readonly windowMs: number;
  private readonly entries = new Map<string, LoginFailureEntry>();

  constructor(options: LoginLockoutOptions = {}) {
    this.maxFailures = options.maxFailures ?? 5;
    this.lockoutMs = options.lockoutMs ?? 15 * 60 * 1000;
    this.windowMs = options.windowMs ?? this.lockoutMs;
  }

  /** Drop the entry when its lock has expired or its window has passed. */
  private prune(key: string, now: number): LoginFailureEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.lockedUntil > 0 && entry.lockedUntil <= now) {
      this.entries.delete(key);
      return undefined;
    }
    if (entry.lockedUntil === 0 && now - entry.windowStart >= this.windowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /** True while the account is inside an unexpired lock. */
  isLocked(key: string, now: number = Date.now()): boolean {
    const entry = this.prune(key, now);
    return Boolean(entry && entry.lockedUntil > now);
  }

  /** Failures counted in the current window (0 after lock/window expiry). */
  failureCount(key: string, now: number = Date.now()): number {
    return this.prune(key, now)?.count ?? 0;
  }

  recordFailure(key: string, now: number = Date.now()): void {
    const existing = this.prune(key, now);
    const entry = existing ?? { count: 0, windowStart: now, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= this.maxFailures) {
      entry.lockedUntil = now + this.lockoutMs;
    }
    this.entries.set(key, entry);
    // Bound memory against attacker-controlled identifier enumeration.
    if (this.entries.size > 10_000) {
      for (const candidate of [...this.entries.keys()]) this.prune(candidate, now);
    }
  }

  clear(key: string): void {
    this.entries.delete(key);
  }
}
