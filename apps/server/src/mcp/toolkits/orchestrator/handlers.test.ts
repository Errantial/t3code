import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as OrchestratorHandlers from "./handlers.ts";
import { OrchestratorToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:swarm-test");
const instanceId = ProviderInstanceId.make("codex");
const scope = {
  environmentId: EnvironmentId.make("environment:swarm-test"),
  requestNamespace: "client:swarm-test",
  thread: {
    threadId,
    providerSessionId: "provider-session:swarm-test",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
} as unknown as McpInvocationContext.McpInvocationScope;

const delegated = (
  input: OrchestratorMcpDelegateTaskInput,
  index: number,
): OrchestratorMcpDelegateTaskResult =>
  ({
    taskId: `task:swarm-${index}`,
    childThreadId: ThreadId.make(`thread:swarm-member-${index}`),
    link: `t3-thread://thread:swarm-member-${index}`,
    status: "running",
    providerInstanceId: input.target?.providerInstanceId ?? instanceId,
    model: input.target?.model ?? "gpt-5",
  }) as OrchestratorMcpDelegateTaskResult;

it.effect("launches each swarm member as an async delegated child", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<OrchestratorMcpDelegateTaskInput>>([]);
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(id === threadId ? liveThreadShell(threadId) : null),
      }),
      Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
        delegateTask: (_scope, input) =>
          Ref.updateAndGet(calls, (current) => [...current, input]).pipe(
            Effect.map((current) => delegated(input, current.length - 1)),
          ),
      }),
    );
    const toolkit = yield* OrchestratorToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer).pipe(
          Layer.provide(dependencies),
        ),
      ),
    );
    const results = yield* toolkit
      .handle("create_swarm", {
        title: "Release hardening",
        members: [
          {
            key: "research",
            title: "Researcher",
            task: "Find the risky areas.",
            target: { providerInstanceId: instanceId, model: "gpt-5" },
          },
          { key: "reviewer", title: "Reviewer", task: "Name the failure modes." },
        ],
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    const result = [...results].at(-1)?.result as
      | {
          readonly launched?: ReadonlyArray<{ readonly key: string }>;
          readonly failed?: ReadonlyArray<unknown>;
        }
      | undefined;
    assert.deepEqual(
      result?.launched?.map((member) => member.key),
      ["research", "reviewer"],
    );
    assert.equal(result?.failed?.length, 0);
    const recorded = yield* Ref.get(calls);
    assert.equal(recorded.length, 2);
    assert.isTrue(recorded.every((call) => call.mode === "async"));
  }),
);
