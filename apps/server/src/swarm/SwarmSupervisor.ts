// @effect-diagnostics effectFnOpportunity:off globalDate:off globalDateInEffect:off -- the scheduler persists wall-clock retry times like the registry does.
import {
  EnvironmentId,
  ProviderSessionId,
  type OrchestrationV2Run,
  type OrchestratorMcpTarget,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SwarmRegistry from "./SwarmRegistry.ts";
import { decideSwarmMember, swarmMemberIsActive } from "./SwarmSupervisor.logic.ts";

const TICK_INTERVAL = Duration.seconds(10);

export interface SwarmSummary {
  readonly architectThreadId: string;
  readonly active: number;
  readonly total: number;
}

export class SwarmSupervisor extends Context.Service<
  SwarmSupervisor,
  {
    /** One reconciliation pass over every recorded swarm. */
    readonly tick: Effect.Effect<void>;
    /** Per-architect counts for the sidebar chip. */
    readonly summaries: Effect.Effect<ReadonlyArray<SwarmSummary>>;
  }
>()("t3/swarm/SwarmSupervisor") {}

const latestActiveRun = (runs: ReadonlyArray<OrchestrationV2Run>): OrchestrationV2Run | undefined =>
  runs
    .filter(ThreadManagementService.isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];

const make = Effect.gen(function* () {
  const registryOption = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const environmentId =
    environment._tag === "Some"
      ? yield* environment.value.getEnvironmentId
      : EnvironmentId.make("local");

  const scopeFor = (
    run: Pick<OrchestrationV2Run, "threadId" | "providerInstanceId">,
    swarmId: string,
    issuedAt: number,
  ): McpInvocationScope => ({
    environmentId,
    capabilities: new Set(["orchestration"]),
    issuedAt,
    requestNamespace: `swarm-supervisor:${swarmId}`,
    thread: {
      threadId: run.threadId,
      providerSessionId: ProviderSessionId.make(`swarm-supervisor:${swarmId}`),
      providerInstanceId: run.providerInstanceId,
    },
    client: undefined,
  });

  const childStatus = (childThreadId: string) =>
    threads.getThreadShell(childThreadId as never).pipe(
      Effect.map((shell) => {
        if (shell === null || shell.deletedAt !== null) return "failed";
        if (shell.activeRunId !== null) return "running";
        if (shell.status === "failed") return "failed";
        return shell.latestRunId === null ? "queued" : "completed";
      }),
      Effect.orElseSucceed(() => "unknown"),
    );

  const reconcile = Effect.gen(function* () {
    if (registryOption._tag === "None") return;
    const registry = registryOption.value;
    const swarms = yield* registry.listAll();
    const now = Date.now();
    for (const swarm of swarms) {
      if (swarm.requestKey !== undefined && swarm.creationResult === undefined) continue;
      yield* Effect.gen(function* () {
        const architect = yield* threads
          .getThreadRecords(swarm.architectThreadId as never, ["runs", "subagents"])
          .pipe(Effect.orElseSucceed(() => undefined));
        if (architect === undefined || architect.thread.deletedAt !== null) return;
        const activeRun = latestActiveRun(architect.runs);
        const live = new Map(
          architect.subagents
            .filter((member) => member.origin === "app_owned")
            .map((member) => [member.id as string, member.status] as const),
        );
        for (const member of swarm.members) {
          const liveStatus = member.taskId === null ? undefined : live.get(member.taskId);
          if (member.status === "cancelled" || member.status === "budget_exhausted") continue;
          const turnsUsed =
            swarm.maxTurns === null
              ? (member.priorTurns ?? 0)
              : yield* SwarmRegistry.memberTurnsUsed(threads, member).pipe(
                  Effect.orElseSucceed(() => undefined),
                );
          if (turnsUsed === undefined) continue;
          const overBudgetChild =
            swarm.maxTurns !== null && turnsUsed > swarm.maxTurns ? member.childThreadId : null;
          const effectiveLive =
            overBudgetChild !== null
              ? yield* childStatus(overBudgetChild)
              : (liveStatus ??
                (member.status === "running" || member.status === "pending"
                  ? member.childThreadId === null
                    ? "failed"
                    : yield* childStatus(member.childThreadId)
                  : undefined));
          const decision = decideSwarmMember({
            status: member.status,
            liveStatus: effectiveLive,
            attempt: member.attempt ?? 0,
            maxAttempts: member.maxAttempts,
            retryAfter: member.retryAfter,
            autoRetry: member.autoRetry,
            maxTurns: swarm.maxTurns,
            turnsUsed,
            architectActive: activeRun !== undefined,
            nowMs: now,
          });
          if (decision.kind === "idle") continue;
          if (decision.kind === "sync") {
            if (decision.status === member.status && decision.lastError === member.lastError) {
              continue;
            }
            yield* registry.replaceMember(swarm.id, member.key, {
              ...member,
              status: decision.status,
              ...(decision.lastError === undefined ? {} : { lastError: decision.lastError }),
              ...(decision.status === "failed" || decision.status === "budget_exhausted"
                ? { retryAfter: null }
                : {}),
            });
            continue;
          }
          if (decision.kind === "schedule") {
            yield* registry.replaceMember(swarm.id, member.key, {
              ...member,
              status: decision.status,
              retryAfter: decision.retryAfter,
              lastError: decision.lastError,
            });
            continue;
          }
          if (decision.kind === "stop") {
            if (member.taskId === null) continue;
            const architectScope = scopeFor(
              {
                threadId: architect.thread.id,
                providerInstanceId: architect.thread.modelSelection.instanceId,
              },
              swarm.id,
              now,
            );
            const cancelled = yield* orchestrator
              .cancelTask(architectScope, {
                taskId: member.taskId as never,
                reason: decision.reason,
              })
              .pipe(Effect.result);
            if (cancelled._tag === "Success") {
              yield* registry.replaceMember(swarm.id, member.key, {
                ...member,
                status: "budget_exhausted",
                lastError: decision.reason,
                autoRetry: false,
                retryAfter: null,
              });
            }
            continue;
          }
          if (activeRun === undefined) continue;
          const retry = yield* orchestrator
            .delegateTask(scopeFor(activeRun, swarm.id, now), {
              task: member.task,
              title: member.title,
              mode: "async",
              ...(member.isolation === undefined ? {} : { isolation: member.isolation }),
              target:
                member.target !== undefined
                  ? (member.target as OrchestratorMcpTarget)
                  : {
                      ...(member.providerInstanceId === ""
                        ? {}
                        : { providerInstanceId: member.providerInstanceId as never }),
                      ...(member.model === null ? {} : { model: member.model }),
                    },
              clientRequestId: `swarm-auto:${swarm.id}:${member.key}:${member.replacementCount ?? 0}:${member.attempt ?? 0}`,
            })
            .pipe(Effect.result);
          if (retry._tag === "Failure") {
            const attempt = (member.attempt ?? 0) + 1;
            yield* registry.replaceMember(swarm.id, member.key, {
              ...member,
              attempt,
              status: "retry_scheduled",
              retryAfter: new Date(
                now + Math.min(15_000 * 2 ** Math.max(0, attempt - 1), 300_000),
              ).toISOString(),
              lastError: retry.failure.message,
            });
            continue;
          }
          yield* registry.replaceMember(swarm.id, member.key, {
            ...member,
            attempt: (member.attempt ?? 0) + 1,
            priorTurns: turnsUsed,
            replacementCount: (member.replacementCount ?? 0) + 1,
            status: retry.success.status,
            taskId: retry.success.taskId,
            childThreadId: retry.success.childThreadId,
            providerInstanceId: retry.success.providerInstanceId,
            model: retry.success.model,
            retryAfter: null,
            lastError: null,
          });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Swarm supervisor could not reconcile a swarm.", {
            swarmId: swarm.id,
            cause,
          }),
        ),
      );
    }
  });
  const tick =
    registryOption._tag === "Some" ? registryOption.value.serialize(reconcile) : reconcile;

  const summaries =
    registryOption._tag === "None"
      ? Effect.succeed([])
      : Effect.map(registryOption.value.listAll(), (swarms) =>
          swarms.map((swarm) => ({
            architectThreadId: swarm.architectThreadId,
            active: swarm.members.filter((member) => swarmMemberIsActive(member.status)).length,
            total: swarm.members.length,
          })),
        );

  yield* Effect.forkScoped(
    Effect.gen(function* () {
      yield* tick.pipe(Effect.ignore);
      return yield* Effect.forever(
        Effect.sleep(TICK_INTERVAL).pipe(Effect.andThen(tick), Effect.ignore),
      );
    }),
  );

  return { tick, summaries };
});

export const layer = Layer.effect(SwarmSupervisor, make);
