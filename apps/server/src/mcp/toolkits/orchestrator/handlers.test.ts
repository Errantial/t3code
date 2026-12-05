import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as SwarmRegistry from "../../../swarm/SwarmRegistry.ts";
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

const layerRegistry = SwarmRegistry.layer.pipe(
  Layer.provide(Sqlite.layerMemory),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "swarm-" })),
  Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);

it.effect("launches each swarm member as an async delegated child", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<OrchestratorMcpDelegateTaskInput>>([]);
    const dependencies = Layer.mergeAll(
      layerRegistry,
      NodeCrypto.layer,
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
    const input = {
      title: "Release hardening",
      clientRequestId: "release-hardening",
      members: [
        {
          key: "research",
          title: "Researcher",
          task: "Find the risky areas.",
          target: { providerInstanceId: instanceId, model: "gpt-5" },
        },
        { key: "reviewer", title: "Reviewer", task: "Name the failure modes." },
      ],
    };
    const create = toolkit.handle("create_swarm", input).pipe(Stream.unwrap, Stream.runCollect);
    const [results, replay] = yield* Effect.all([create, create], { concurrency: 2 }).pipe(
      Effect.provide(dependencies),
    );
    assert.deepEqual([...replay].at(-1)?.result, [...results].at(-1)?.result);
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

it.effect("reads partial swarms and keeps cancelled creation from replaying", () =>
  Effect.gen(function* () {
    const dependencies = Layer.mergeAll(
      layerRegistry,
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
        getThreadRecords: () => Effect.succeed({ subagents: [] } as never),
      }),
      Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
        delegateTask: (_scope, input) =>
          input.title === "Unavailable"
            ? Effect.fail(
                new OrchestratorMcpFailure({ code: "orchestration_error", message: "Unavailable" }),
              )
            : Effect.succeed(delegated(input, 0)),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* OrchestratorToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer)),
      );
      const input = {
        title: "Partial swarm",
        clientRequestId: "partial",
        members: [
          { key: "ok", title: "Available", task: "Run a test." },
          { key: "failed", title: "Unavailable", task: "Run a test." },
        ],
      };
      const created = yield* toolkit
        .handle("create_swarm", input)
        .pipe(Stream.unwrap, Stream.runCollect);
      assert.isFalse([...created].at(-1)?.isFailure);

      const registry = yield* SwarmRegistry.SwarmRegistry;
      const pendingInput = { ...input, clientRequestId: "pending" };
      const pending = yield* registry.create({
        architectThreadId: threadId,
        requestKey: JSON.stringify([scope.requestNamespace, pendingInput.clientRequestId]),
        creationInput: pendingInput,
        title: "Interrupted creation",
        maxTurns: null,
        members: [],
      });
      yield* registry.replace({ ...pending, createdAt: "2099-01-01T00:00:00.000Z" });

      const status = yield* toolkit
        .handle("swarm_status", {})
        .pipe(Stream.unwrap, Stream.runCollect);
      assert.isFalse([...status].at(-1)?.isFailure);
      const roster = [...status].at(-1)?.result as
        | { members: ReadonlyArray<{ title: string; providerInstanceId: string | null }> }
        | undefined;
      assert.deepEqual(
        roster?.members.map(({ title, providerInstanceId }) => ({ title, providerInstanceId })),
        [
          { title: "Available", providerInstanceId: instanceId },
          { title: "Unavailable", providerInstanceId: null },
        ],
      );

      const cancelled = yield* toolkit
        .handle("swarm_cancel", { taskIds: [] })
        .pipe(Stream.unwrap, Stream.runCollect);
      assert.isFalse([...cancelled].at(-1)?.isFailure);
      assert.isTrue((yield* registry.get(pending.id))?.creationCancelled);
      const replay = yield* toolkit
        .handle("create_swarm", pendingInput)
        .pipe(Stream.unwrap, Stream.runCollect);
      assert.isTrue([...replay].at(-1)?.isFailure);
      assert.match(JSON.stringify([...replay].at(-1)?.result), /cancelled during creation/);
    }).pipe(Effect.provide(dependencies));
  }),
);
