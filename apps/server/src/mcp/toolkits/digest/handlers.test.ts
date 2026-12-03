import { assert, it } from "@effect/vitest";
import { EnvironmentId, type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as DigestHandlers from "./handlers.ts";

const thread = (id: string, status: string, extra: Partial<OrchestrationV2ThreadShell> = {}) => ({
  ...liveThreadShell(ThreadId.make(id)),
  status,
  ...extra,
});

const scope = {
  environmentId: EnvironmentId.make("environment:digest"),
  requestNamespace: "client:digest",
  thread: undefined,
  client: { sessionId: "digest", label: "Digest", access: "read-only" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
} as unknown as McpInvocationContext.McpInvocationScope;

const layerWith = (input: {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly shell?: OrchestrationV2ThreadShell;
  readonly records?: unknown;
}) =>
  Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    Layer.mock(PeerForwarding.PeerForwarding)({}),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getShellSnapshot: () =>
        Effect.succeed({ threads: input.threads, archivedThreads: [] } as never),
      getThreadShell: () => Effect.succeed(input.shell ?? null),
      getProjectThreadRecords: () => Effect.succeed(input.records as never),
    }),
  );

const toolkitWith = (input: Parameters<typeof layerWith>[0]) =>
  DigestHandlers.DigestToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(DigestHandlers.layer).pipe(Layer.provide(layerWith(input))),
    ),
  );

const call = <A>(toolkit: A, name: string, args: Record<string, unknown>) =>
  (toolkit as { handle: (name: string, args: unknown) => Stream.Stream<unknown> })
    .handle(name, args)
    .pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((result) => [...result].at(-1)?.result),
    );

it.effect("workspace_digest ranks actionable plans first and skips subagents", () =>
  Effect.gen(function* () {
    const plan = thread("thread:plan", "completed", { hasActionableProposedPlan: true } as never);
    const working = thread("thread:working", "running");
    const subagent = thread("thread:subagent", "running", {
      lineage: {
        rootThreadId: ThreadId.make("thread:plan"),
        parentThreadId: ThreadId.make("thread:plan"),
        relationshipToParent: "subagent",
      },
    } as never);
    const toolkit = yield* toolkitWith({ threads: [working, subagent, plan] });
    const result = (yield* call(toolkit, "workspace_digest", {})) as {
      threads: ReadonlyArray<{ threadId: string }>;
    };
    assert.deepEqual(
      result.threads.map((entry) => entry.threadId),
      ["thread:plan", "thread:working"],
    );
  }),
);

it.effect("thread_digest withholds webhook tokens and reports a pending question", () =>
  Effect.gen(function* () {
    const shell = thread("thread:digest", "waiting");
    const toolkit = yield* toolkitWith({
      threads: [shell],
      shell,
      records: {
        thread: shell,
        runs: [{ status: "waiting" }],
        messages: [
          {
            role: "assistant",
            text: "Sent https://example.com/api/hooks/abc/SECRET and waiting.",
          },
        ],
        runtimeRequests: [{ id: "request:1", kind: "user_input", status: "pending" }],
      },
    });
    const result = (yield* call(toolkit, "thread_digest", { threadId: shell.id })) as {
      spoken: string;
      attention: string;
    };
    assert.equal(result.attention, "needs-input");
    assert.notInclude(result.spoken, "SECRET");
    assert.include(result.spoken, "waiting for your answer");
  }),
);
