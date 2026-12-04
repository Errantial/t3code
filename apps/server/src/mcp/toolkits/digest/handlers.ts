import {
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { withoutWebhookUrlToken } from "../../../scheduledTasks/webhookUrlToken.ts";
import { readThread } from "../../threadAccess.ts";
import type { OrchestrationV2RuntimeRequest, OrchestrationV2Run } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
} as const;

const environmentField = {
  environmentId: OrchestratorMcpEnvironmentTarget,
} as const;

const ThreadDigestTool = Tool.make("thread_digest", {
  ...base,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    PeerForwarding.PeerForwarding,
  ],
  description:
    "A plain-language, TTS-friendly digest of one thread: what it is doing, the latest reply, and anything it waits on.",
  parameters: Schema.Struct({
    ...environmentField,
    threadId: ThreadId,
    maxReplyChars: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 4000 })),
    ),
  }),
  success: Schema.Struct({
    spoken: Schema.String,
    attention: Schema.Literals([
      "needs-approval",
      "needs-input",
      "plan-ready",
      "working",
      "error",
      "done",
      "idle",
    ]),
    pendingRequests: Schema.Array(
      Schema.Struct({
        requestId: Schema.String,
        kind: Schema.String,
      }),
    ),
    threadId: ThreadId,
  }),
}).annotate(Tool.Readonly, true);

const WorkspaceDigestTool = Tool.make("workspace_digest", {
  ...base,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    PeerForwarding.PeerForwarding,
  ],
  description:
    "A one-line-per-thread, TTS-friendly briefing across this machine. Needs-attention threads first, then working, then recently finished. Pages with `cursor` and `limit`.",
  parameters: Schema.Struct({
    ...environmentField,
    projectId: Schema.optional(Schema.String),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    spoken: Schema.String,
    threads: Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        projectId: Schema.String,
        title: Schema.String,
        status: Schema.String,
        link: Schema.optional(Schema.String),
      }),
    ),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
}).annotate(Tool.Readonly, true);

export const DigestToolkit = Toolkit.make(ThreadDigestTool, WorkspaceDigestTool);

type DigestAttention =
  | "needs-approval"
  | "needs-input"
  | "plan-ready"
  | "working"
  | "error"
  | "done"
  | "idle";

function digestAttention(
  runs: ReadonlyArray<OrchestrationV2Run>,
  pending: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  hasActionablePlan = false,
): DigestAttention {
  if (pending.some((request) => request.kind === "permission")) return "needs-approval";
  if (pending.length > 0) return "needs-input";
  if (runs.some(ThreadManagement.isActiveRun)) return "working";
  // A thread that failed once and recovered is not in an error state now.
  const latestTerminal = runs
    .filter((run) => ThreadManagement.isTerminalRunStatus(run.status))
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
  if (latestTerminal?.status === "failed") return "error";
  if (hasActionablePlan) return "plan-ready";
  if (latestTerminal?.status === "completed") return "done";
  return "idle";
}

function speakAttention(attention: DigestAttention): string {
  switch (attention) {
    case "needs-approval":
      return "waiting for approval";
    case "needs-input":
      return "waiting for your answer";
    case "plan-ready":
      return "ready with a plan";
    case "working":
      return "still working";
    case "error":
      return "in error";
    case "done":
      return "finished";
    default:
      return "idle";
  }
}

function speakStatus(status: string): string {
  switch (status) {
    case "failed":
      return "hit an error";
    case "waiting":
      return "is waiting for you";
    case "running":
    case "starting":
    case "preparing":
      return "is working";
    case "completed":
      return "finished";
    default:
      return "is idle";
  }
}

function stripForVoice(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const failure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const handlers = {
  workspace_digest: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* PeerForwarding.PeerForwarding;
      const remote = PeerForwarding.remoteTarget(scope, input.environmentId);
      if (remote !== undefined) {
        return yield* service.call(scope, DigestToolkit.tools.workspace_digest, remote, input);
      }
      const threadManagement = yield* ThreadManagement.ThreadManagementService;
      const snapshot = yield* threadManagement
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.mapError(failure));
      const shells = snapshot.threads.filter(
        (thread) => input.projectId === undefined || String(thread.projectId) === input.projectId,
      );
      const active = shells
        .filter(
          (thread) =>
            thread.deletedAt === null &&
            thread.archivedAt === null &&
            thread.lineage.relationshipToParent !== "subagent",
        )
        .sort((left, right) => {
          const rankOf = (thread: (typeof shells)[number]) =>
            (thread as { readonly hasActionableProposedPlan?: boolean })
              .hasActionableProposedPlan === true
              ? 0
              : thread.status === "failed" || thread.status === "waiting"
                ? 0
                : thread.status === "running" ||
                    thread.status === "starting" ||
                    thread.status === "preparing"
                  ? 1
                  : thread.status === "completed"
                    ? 2
                    : 3;
          return (
            rankOf(left) - rankOf(right) ||
            String(right.updatedAt).localeCompare(String(left.updatedAt))
          );
        })
        .map((thread) => ({
          threadId: thread.id,
          projectId: String(thread.projectId),
          title: thread.title,
          status: thread.status,
        }));
      const offset = input.cursor ?? 0;
      const limit = input.limit ?? 20;
      const page = active.slice(offset, offset + limit);
      const spoken = page
        .map((thread) => `${thread.title}: ${speakStatus(thread.status)}.`)
        .join(" ");
      return {
        spoken: spoken.length === 0 ? "No active threads." : spoken,
        threads: page.map((thread) => ({
          ...thread,
          link: McpInvocationContext.threadLinkFor(scope, thread.threadId),
        })),
        nextCursor: offset + limit < active.length ? offset + limit : null,
      };
    }),
  ),
  thread_digest: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* PeerForwarding.PeerForwarding;
      const remote = PeerForwarding.remoteTarget(scope, input.environmentId);
      if (remote !== undefined) {
        return yield* service.call(scope, DigestToolkit.tools.thread_digest, remote, input);
      }
      const { projection } = yield* readThread(input.threadId, [
        "runs",
        "messages",
        "runtimeRequests",
      ]);
      const pending = projection.runtimeRequests.filter((request) => request.status === "pending");
      const attention = digestAttention(
        projection.runs,
        pending,
        (projection.thread as { readonly hasActionableProposedPlan?: boolean })
          .hasActionableProposedPlan === true,
      );
      const lastAssistant = [...projection.messages]
        .reverse()
        .find((message) => message.role === "assistant");
      const parts = [`Thread "${projection.thread.title}" is ${speakAttention(attention)}.`];
      if (lastAssistant !== undefined) {
        const text = stripForVoice(withoutWebhookUrlToken(lastAssistant.text));
        const limit = input.maxReplyChars ?? 800;
        parts.push(`Latest reply: ${text.slice(0, limit)}${text.length > limit ? "…" : ""}`);
      }
      for (const request of pending) {
        parts.push(
          request.kind === "permission"
            ? "It is asking for permission."
            : "It has a question for you.",
        );
      }
      return {
        spoken: parts.join(" "),
        attention,
        pendingRequests: pending.map((request) => ({
          requestId: String(request.id),
          kind: request.kind,
        })),
        threadId: projection.thread.id,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof DigestToolkit.tools>;

export const layer = McpToolAccess.toLayer(DigestToolkit, handlers);
