// @effect-diagnostics globalDate:off -- retry windows are wall-clock times persisted in the registry.
/** Pure retry/budget decisions for the swarm supervisor. */

export const SWARM_MEMBER_MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 15_000;
const RETRY_CAP_MS = 5 * 60_000;

const SUCCESS_STATUSES = new Set(["completed", "succeeded", "idle"]);
const FAILURE_STATUSES = new Set(["failed", "error", "cancelled", "interrupted", "rolled_back"]);
const RETRYABLE_STATUSES = new Set(["failed", "error"]);
const ACTIVE_STATUSES = new Set([
  "queued",
  "preparing",
  "pending",
  "starting",
  "running",
  "waiting",
]);

export type SwarmMemberDecision =
  | { readonly kind: "idle" }
  | {
      readonly kind: "sync";
      readonly status: string;
      readonly lastError?: string;
    }
  | {
      readonly kind: "schedule";
      readonly status: "retry_scheduled";
      readonly retryAfter: string;
      readonly lastError: string;
    }
  | { readonly kind: "retry" }
  | { readonly kind: "stop"; readonly reason: string };

export function swarmRetryDelayMs(attempt: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1), RETRY_CAP_MS);
}

/**
 * One member's next supervisor action. A live child status wins over the stored
 * status, so a restart or an external stop is noticed without another event.
 */
export function decideSwarmMember(input: {
  readonly status: string;
  readonly liveStatus?: string | undefined;
  readonly attempt: number;
  readonly maxAttempts?: number | undefined;
  readonly retryAfter?: string | null | undefined;
  readonly autoRetry?: boolean | undefined;
  readonly maxTurns?: number | null | undefined;
  readonly turnsUsed?: number | undefined;
  readonly architectActive: boolean;
  readonly nowMs: number;
}): SwarmMemberDecision {
  const status = input.liveStatus ?? input.status;
  const maxAttempts = input.maxAttempts ?? SWARM_MEMBER_MAX_ATTEMPTS;
  const autoRetry = input.autoRetry !== false;

  if (ACTIVE_STATUSES.has(status)) {
    if (input.maxTurns != null && input.maxTurns > 0 && (input.turnsUsed ?? 0) > input.maxTurns) {
      return {
        kind: "stop",
        reason: `Used its ${input.maxTurns} turn budget.`,
      };
    }
    return status === input.status ? { kind: "idle" } : { kind: "sync", status };
  }

  if (SUCCESS_STATUSES.has(status)) {
    return status === input.status ? { kind: "idle" } : { kind: "sync", status };
  }

  if (FAILURE_STATUSES.has(status) || status === "retry_scheduled") {
    if (!autoRetry) {
      return status === "cancelled" && input.status === "cancelled"
        ? { kind: "idle" }
        : { kind: "sync", status: "cancelled", lastError: "Stopped by user." };
    }
    // A stop is a person's decision; only provider failures are retried.
    if (!RETRYABLE_STATUSES.has(status) && status !== "retry_scheduled") {
      return { kind: "sync", status, lastError: "Stopped before completion." };
    }
    if (input.maxTurns != null && (input.turnsUsed ?? 0) >= input.maxTurns) {
      return {
        kind: "sync",
        status: "budget_exhausted",
        lastError: `Used its ${input.maxTurns} turn budget.`,
      };
    }
    if (input.attempt >= maxAttempts) {
      const lastError = `Retries exhausted after ${input.attempt} attempts.`;
      return input.status === "failed" && input.retryAfter === null
        ? { kind: "idle" }
        : { kind: "sync", status: "failed", lastError };
    }
    if (input.retryAfter == null) {
      const retryAt = new Date(input.nowMs + swarmRetryDelayMs(input.attempt)).toISOString();
      return {
        kind: "schedule",
        status: "retry_scheduled",
        retryAfter: retryAt,
        lastError: `Member ${status}.`,
      };
    }
    const due = Date.parse(input.retryAfter);
    if (!Number.isFinite(due) || due > input.nowMs || !input.architectActive) {
      return { kind: "idle" };
    }
    return { kind: "retry" };
  }

  return { kind: "idle" };
}

/** Active swarm members counted by the sidebar chip. */
export function swarmMemberIsActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status) || status === "retry_scheduled";
}
