import { assert, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SwarmRegistry from "./SwarmRegistry.ts";
import * as SwarmSupervisor from "./SwarmSupervisor.ts";

it.effect("stops a local member's excess turn while its architect is idle", () =>
  Effect.gen(function* () {
    const architectId = ThreadId.make("thread:architect");
    const childId = ThreadId.make("thread:child");
    const taskId = NodeId.make("task:swarm-child");
    const architect = liveThreadShell(architectId, { activeRunId: null });
    const child = liveThreadShell(childId, { activeRunId: RunId.make("run:excess") });
    const record = yield* Ref.make<SwarmRegistry.SwarmRecord>({
      id: "swarm-1",
      architectThreadId: architectId,
      title: "Budget",
      createdAt: "2026-12-05T00:00:00.000Z",
      maxTurns: 1,
      members: [
        {
          key: "child",
          title: "Child",
          task: "Work on the test.",
          taskId,
          childThreadId: childId,
          status: "completed",
          providerInstanceId: child.providerInstanceId,
          model: child.modelSelection.model,
        },
      ],
    });
    const stopped = yield* Ref.make<ReadonlyArray<string>>([]);
    const registry = Layer.mock(SwarmRegistry.SwarmRegistry)({
      serialize: (effect) => effect,
      listAll: () => Ref.get(record).pipe(Effect.map((swarm) => [swarm])),
      replaceMember: (_id, _key, member) =>
        Ref.updateAndGet(record, (swarm) => ({ ...swarm, members: [member] })),
    });
    yield* Effect.gen(function* () {
      const supervisor = yield* SwarmSupervisor.SwarmSupervisor;
      yield* supervisor.tick;
      assert.include(yield* Ref.get(stopped), taskId);
      assert.equal((yield* Ref.get(record)).members[0]?.status, "budget_exhausted");
    }).pipe(
      Effect.provide(
        SwarmSupervisor.layer.pipe(
          Layer.provide(registry),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () => Effect.succeed(child),
              getThreadRecords: (id) =>
                Effect.succeed(
                  (id === architectId
                    ? {
                        thread: architect,
                        runs: [],
                        subagents: [{ id: taskId, origin: "app_owned", status: "completed" }],
                      }
                    : { thread: child, runs: [{}, {}], subagents: [] }) as never,
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
              cancelTask: (scope, input) => {
                assert.equal(scope.thread?.threadId, architectId);
                return Ref.update(stopped, (seen) => [...seen, input.taskId]).pipe(
                  Effect.as({ taskId: input.taskId, status: "cancel_requested" as const }),
                );
              },
            }),
          ),
        ),
      ),
    );
  }),
);
