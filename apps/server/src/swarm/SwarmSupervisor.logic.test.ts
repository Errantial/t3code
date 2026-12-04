// @effect-diagnostics globalDate:off -- expectations compare persisted wall-clock retry times.
import { describe, expect, it } from "vite-plus/test";

import {
  SWARM_MEMBER_MAX_ATTEMPTS,
  decideSwarmMember,
  swarmMemberIsActive,
  swarmRetryDelayMs,
} from "./SwarmSupervisor.logic.ts";

const NOW = Date.parse("2026-12-04T00:00:00.000Z");

const base = {
  status: "running",
  attempt: 0,
  maxAttempts: SWARM_MEMBER_MAX_ATTEMPTS,
  retryAfter: null,
  autoRetry: true,
  maxTurns: null,
  turnsUsed: 0,
  architectActive: true,
  nowMs: NOW,
} as const;

describe("decideSwarmMember", () => {
  it("leaves a running member alone through its last permitted turn", () => {
    expect(decideSwarmMember(base)).toEqual({ kind: "idle" });
    expect(decideSwarmMember({ ...base, maxTurns: 5, turnsUsed: 4 })).toEqual({ kind: "idle" });
    expect(decideSwarmMember({ ...base, maxTurns: 5, turnsUsed: 5 })).toEqual({ kind: "idle" });
    expect(decideSwarmMember({ ...base, maxTurns: 5, turnsUsed: 6 })).toEqual({
      kind: "stop",
      reason: "Used its 5 turn budget.",
    });
  });

  it("schedules the first retry with exponential backoff", () => {
    expect(swarmRetryDelayMs(1)).toBe(15_000);
    expect(swarmRetryDelayMs(2)).toBe(30_000);
    expect(swarmRetryDelayMs(10)).toBe(300_000);
    expect(decideSwarmMember({ ...base, status: "failed" })).toEqual({
      kind: "schedule",
      status: "retry_scheduled",
      retryAfter: new Date(NOW + 15_000).toISOString(),
      lastError: "Member failed.",
    });
  });

  it("retries when the scheduled time passes and the architect is active", () => {
    const retryAfter = new Date(NOW - 1).toISOString();
    expect(
      decideSwarmMember({
        ...base,
        status: "retry_scheduled",
        retryAfter,
        maxTurns: 2,
        turnsUsed: 2,
      }),
    ).toEqual({ kind: "sync", status: "budget_exhausted", lastError: "Used its 2 turn budget." });
    expect(decideSwarmMember({ ...base, status: "retry_scheduled", retryAfter })).toEqual({
      kind: "retry",
    });
    expect(
      decideSwarmMember({
        ...base,
        status: "retry_scheduled",
        retryAfter,
        architectActive: false,
      }),
    ).toEqual({ kind: "idle" });
  });

  it("stops retrying a member that used its attempts", () => {
    expect(
      decideSwarmMember({
        ...base,
        status: "retry_scheduled",
        attempt: SWARM_MEMBER_MAX_ATTEMPTS,
        retryAfter: new Date(NOW - 1).toISOString(),
      }),
    ).toEqual({ kind: "sync", status: "failed", lastError: "Retries exhausted after 3 attempts." });
  });

  it("does not restart a member the user stopped", () => {
    expect(
      decideSwarmMember({
        ...base,
        status: "failed",
        autoRetry: false,
        liveStatus: "cancelled",
      }),
    ).toEqual({ kind: "sync", status: "cancelled", lastError: "Stopped by user." });
  });

  it("treats a stop as terminal, not a provider failure to retry", () => {
    expect(decideSwarmMember({ ...base, status: "interrupted" })).toEqual({
      kind: "sync",
      status: "interrupted",
      lastError: "Stopped before completion.",
    });
    expect(decideSwarmMember({ ...base, status: "cancelled" })).toEqual({
      kind: "sync",
      status: "cancelled",
      lastError: "Stopped before completion.",
    });
  });

  it("trusts a live status over the stored one after a restart", () => {
    expect(decideSwarmMember({ ...base, status: "running", liveStatus: "completed" })).toEqual({
      kind: "sync",
      status: "completed",
    });
    expect(decideSwarmMember({ ...base, status: "running", liveStatus: "failed" })).toMatchObject({
      kind: "schedule",
    });
  });

  it("counts queued retries as active for the sidebar chip", () => {
    expect(swarmMemberIsActive("running")).toBe(true);
    expect(swarmMemberIsActive("retry_scheduled")).toBe(true);
    expect(swarmMemberIsActive("completed")).toBe(false);
  });
});
