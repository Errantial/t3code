import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerSettings,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildStatusEstimateSummary,
  resolveStatusEstimateModelSelection,
  statusEstimateWaitMs,
} from "./StatusEstimateService.ts";

const startedAt = DateTime.makeUnsafe("2026-12-04T10:00:00.000Z");
const now = DateTime.makeUnsafe("2026-12-04T10:01:05.000Z");

const projection = {
  thread: {
    title: "Fix the failing suite",
  },
  runs: [
    {
      id: RunId.make("run-1"),
      status: "running",
      userMessageId: MessageId.make("request-1"),
      requestedAt: startedAt,
      startedAt,
    },
  ],
  messages: [
    {
      id: MessageId.make("request-1"),
      role: "user",
      text: "Fix the failing test suite",
      streaming: false,
    },
    { role: "assistant", text: "I will run the tests first.", streaming: false },
    { role: "assistant", text: "partial", streaming: true },
  ],
  plans: [
    {
      kind: "todo_list",
      runId: RunId.make("run-1"),
      status: "active",
      steps: [
        { text: "Run the suite", status: "completed" },
        { text: "Fix the failure", status: "running" },
        { text: "Re-run tests", status: "pending" },
      ],
    },
  ],
  turnItems: [
    {
      type: "command_execution",
      runId: RunId.make("run-1"),
      status: "completed",
      ordinal: 1,
      input: "pnpm test",
    },
    {
      type: "file_change",
      runId: RunId.make("run-1"),
      status: "completed",
      ordinal: 2,
      fileName: "src/math.ts",
    },
  ],
} as unknown as Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "messages" | "plans" | "turnItems"
>;

describe("buildStatusEstimateSummary", () => {
  it("includes the request, plan state, recent activity and elapsed time", () => {
    const summary = buildStatusEstimateSummary({
      projection,
      runId: RunId.make("run-1"),
      now,
    });

    expect(summary).toContain("Fix the failing suite");
    expect(summary).toContain("elapsed 65s");
    expect(summary).toContain("User: Fix the failing test suite");
    expect(summary).toContain("Assistant: I will run the tests first.");
    expect(summary).not.toContain("partial");
    expect(summary).toContain("[x] Run the suite");
    expect(summary).toContain("[~] Fix the failure");
    expect(summary).toContain("Ran command (completed): pnpm test");
    expect(summary).toContain("Edited src/math.ts (completed)");
  });

  it("keeps the current request and bounds the summary for noisy turns", () => {
    const large = "x".repeat(40_000);
    const message = projection.messages[1]!;
    const tool = projection.turnItems[0]!;
    const summary = buildStatusEstimateSummary({
      projection: {
        ...projection,
        messages: [
          projection.messages[0]!,
          ...Array.from({ length: 8 }, () => ({ ...message, text: large })),
        ],
        turnItems: Array.from({ length: 100 }, (_, ordinal) => ({
          ...tool,
          type: "dynamic_tool",
          ordinal,
          toolName: ordinal === 0 ? "older tool" : large,
        })) as typeof projection.turnItems,
      },
      runId: RunId.make("run-1"),
      now,
    });
    expect(summary).toContain("Request:\nUser: Fix the failing test suite");
    expect(summary).not.toContain("older tool");
    expect(summary.length).toBeLessThanOrEqual(10_000);
  });

  it("returns an empty summary for an unknown run", () => {
    expect(buildStatusEstimateSummary({ projection, runId: RunId.make("missing"), now })).toBe("");
  });
});

describe("statusEstimateWaitMs", () => {
  it("allows the turn-start call and spaces later calls by the interval", () => {
    expect(statusEstimateWaitMs({ lastCalledAt: null, intervalSeconds: 15, now: 1_000 })).toBe(0);
    expect(statusEstimateWaitMs({ lastCalledAt: 1_000, intervalSeconds: 15, now: 5_000 })).toBe(
      11_000,
    );
    expect(statusEstimateWaitMs({ lastCalledAt: 1_000, intervalSeconds: 15, now: 20_000 })).toBe(0);
  });
});

describe("resolveStatusEstimateModelSelection", () => {
  it("follows the text generation model until one is picked", () => {
    expect(resolveStatusEstimateModelSelection(DEFAULT_SERVER_SETTINGS)).toEqual(
      DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
    );
    const pinned = {
      ...DEFAULT_SERVER_SETTINGS,
      statusEstimateModelSelection: {
        ...DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
        model: "status-model",
      },
    } satisfies ServerSettings;
    expect(resolveStatusEstimateModelSelection(pinned).model).toBe("status-model");
  });
});
