import {
  type OrchestratorMcpCreateSwarmResult,
  type OrchestratorMcpSwarmMemberFailure,
  OrchestratorMcpFailure,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { OrchestratorToolkit } from "./tools.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ThreadHandoff from "../../../peer/handoff/ThreadHandoff.ts";
import { readCaller } from "../../threadAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as SwarmRegistry from "../../../swarm/SwarmRegistry.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ThreadMetadataMcpService from "../../ThreadMetadataMcpService.ts";

const swarmRequestKey = (namespace: string, requestId: string) =>
  JSON.stringify([namespace, requestId]);

const handlers = {
  orchestrator_capabilities: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.capabilities(scope, input);
    }),
  ),
  delegate_task: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.delegateTask(scope, input);
    }),
  ),
  create_swarm: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const keys = new Set<string>();
      for (const member of input.members) {
        if (keys.has(member.key)) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Swarm member key '${member.key}' is repeated. Give every member a unique key.`,
          });
        }
        keys.add(member.key);
      }
      const registry = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
      const architectThreadId = scope.thread?.threadId;
      if (architectThreadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Create a swarm from its architect thread.",
        });
      }
      const requestId =
        input.clientRequestId ??
        (yield* SecureRandom.SecureRandom.pipe(Effect.flatMap((random) => random.uuidV4())));
      const requestKey = swarmRequestKey(scope.requestNamespace, requestId);
      const store = registry._tag === "Some" ? registry.value : undefined;
      const existing =
        store === undefined
          ? undefined
          : (yield* store.listForThread(architectThreadId)).find(
              (swarm) => swarm.requestKey === requestKey,
            );
      if (existing?.creationResult !== undefined) return existing.creationResult;
      if (existing?.creationCancelled === true) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This swarm was cancelled during creation.",
        });
      }
      const record =
        existing ??
        (store === undefined
          ? undefined
          : yield* store.create({
              architectThreadId,
              requestKey,
              title: input.title,
              creationInput: input,
              maxTurns: input.maxTurns ?? null,
              members: [],
            }));
      const creation = record?.creationInput ?? input;
      const outcomes = yield* Effect.forEach(
        creation.members,
        (member, index) =>
          service
            .delegateTask(scope, {
              task: member.task,
              title: member.title,
              ...(member.role === undefined ? {} : { role: member.role }),
              ...(member.target === undefined ? {} : { target: member.target }),
              ...(member.isolation === undefined ? {} : { isolation: member.isolation }),
              mode: "async",
              clientRequestId: `${requestId}:${index}:${member.key}`,
            })
            .pipe(
              Effect.map((value) => ({ member, outcome: "launched" as const, value })),
              Effect.catch((failure) =>
                Effect.succeed({ member, outcome: "failed" as const, failure }),
              ),
            ),
        { concurrency: 1 },
      );
      const launched = outcomes.flatMap((entry) => {
        if (entry.outcome !== "launched") return [];
        const { member, value } = entry;
        return [
          {
            key: member.key,
            title: member.title,
            taskId: value.taskId,
            childThreadId: value.childThreadId,
            ...(value.link === undefined ? {} : { link: value.link }),
            status: value.status,
            providerInstanceId: value.providerInstanceId,
            model: value.model,
            ...(value.options === undefined ? {} : { options: value.options }),
          },
        ];
      });
      const failed: ReadonlyArray<OrchestratorMcpSwarmMemberFailure> = outcomes.flatMap((entry) => {
        if (entry.outcome !== "failed") return [];
        const { member, failure } = entry;
        return [{ key: member.key, title: member.title, message: failure.message }];
      });
      const result = {
        title: creation.title,
        ...(record === undefined ? {} : { swarmId: record.id }),
        launched,
        failed,
      } satisfies OrchestratorMcpCreateSwarmResult;
      if (store !== undefined && record !== undefined) {
        const { creationInput: _creationInput, ...completed } = record;
        yield* store.replace({
          ...completed,
          creationResult: result,
          members: outcomes.map((entry) => ({
            key: entry.member.key,
            title: entry.member.title,
            task: entry.member.task,
            taskId: entry.outcome === "launched" ? entry.value.taskId : null,
            childThreadId: entry.outcome === "launched" ? entry.value.childThreadId : null,
            status: entry.outcome === "launched" ? entry.value.status : "failed",
            providerInstanceId:
              entry.outcome === "launched"
                ? entry.value.providerInstanceId
                : (entry.member.target?.providerInstanceId ?? ""),
            model:
              entry.outcome === "launched"
                ? entry.value.model
                : (entry.member.target?.model ?? null),
            ...(entry.member.isolation === undefined ? {} : { isolation: entry.member.isolation }),
            ...(entry.member.target === undefined ? {} : { target: entry.member.target }),
            attempt: entry.outcome === "launched" ? 0 : 1,
            maxAttempts: 3,
            retryAfter: null,
            autoRetry: true,
            ...(entry.outcome === "failed" ? { lastError: entry.failure.message } : {}),
          })),
        });
      }
      return result;
    }).pipe(SwarmRegistry.serializeIfAvailable),
  ),
  swarm_retry: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const registry = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
      if (registry._tag === "None") {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The swarm registry is unavailable.",
        });
      }
      const swarm = yield* registry.value.get(input.swarmId);
      if (swarm === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `No swarm with id ${input.swarmId}.`,
        });
      }
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.thread?.threadId !== swarm.architectThreadId) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the swarm's architect thread can retry its members.",
        });
      }
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const { threads } = yield* readCaller();
      const live = yield* threads
        .getThreadRecords(swarm.architectThreadId as never, ["subagents"])
        .pipe(Effect.orElseSucceed(() => ({ subagents: [] }) as never));
      const liveStatus = new Map(live.subagents.map((entry) => [entry.id, entry.status]));
      const keys = input.keys === undefined ? undefined : new Set(input.keys);
      const retried: Array<string> = [];
      for (const member of swarm.members) {
        if (keys !== undefined && !keys.has(member.key)) continue;
        const status =
          member.taskId === null
            ? member.status
            : (liveStatus.get(member.taskId as never) ?? member.status);
        if (
          status === "running" ||
          status === "pending" ||
          status === "starting" ||
          status === "queued" ||
          status === "completed" ||
          status === "idle"
        )
          continue;
        const turnsUsed =
          swarm.maxTurns === null
            ? (member.priorTurns ?? 0)
            : yield* SwarmRegistry.memberTurnsUsed(threads, member).pipe(
                Effect.orElseSucceed(() => undefined),
              );
        if (turnsUsed === undefined || (swarm.maxTurns !== null && turnsUsed >= swarm.maxTurns)) {
          continue;
        }
        const result = yield* service
          .delegateTask(scope, {
            task: member.task,
            title: member.title,
            mode: "async",
            ...(member.isolation === undefined ? {} : { isolation: member.isolation }),
            target:
              member.target !== undefined
                ? (member.target as never)
                : {
                    ...(member.providerInstanceId === ""
                      ? {}
                      : { providerInstanceId: member.providerInstanceId as never }),
                    ...(member.model === null ? {} : { model: member.model }),
                  },
            clientRequestId: `swarm-retry:${swarm.id}:${member.key}:${member.replacementCount ?? 0}`,
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (result === undefined) continue;
        yield* registry.value.replaceMember(swarm.id, member.key, {
          ...member,
          attempt: 0,
          priorTurns: turnsUsed,
          replacementCount: (member.replacementCount ?? 0) + 1,
          autoRetry: true,
          retryAfter: null,
          lastError: null,
          taskId: result.taskId,
          childThreadId: result.childThreadId,
          status: result.status,
          providerInstanceId: result.providerInstanceId,
          model: result.model,
        });
        retried.push(member.key);
      }
      return { swarmId: swarm.id, retried };
    }).pipe(SwarmRegistry.serializeIfAvailable),
  ),
  swarm_verify: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { limits } = yield* readCaller();
      if (limits.runtimeMode !== "full-access") {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Verification runs commands on the host and needs a full-access caller.",
        });
      }
      const registry = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
      if (registry._tag === "None") {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The swarm registry is unavailable.",
        });
      }
      const swarm = yield* registry.value.get(input.swarmId);
      if (swarm === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `No swarm with id ${input.swarmId}.`,
        });
      }
      const { threads } = yield* readCaller();
      const runner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
      if (runner._tag === "None") {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The process runner is unavailable.",
        });
      }
      const keys = input.keys === undefined ? undefined : new Set(input.keys);
      const results: Array<{
        key: string;
        cwd: string;
        exitCode: number;
        stdout: string;
        stderr: string;
      }> = [];
      for (const member of swarm.members) {
        if (keys !== undefined && !keys.has(member.key)) continue;
        if (member.childThreadId === null) {
          results.push({
            key: member.key,
            cwd: "",
            exitCode: -1,
            stdout: "",
            stderr: "Member has no child checkout to verify.",
          });
          continue;
        }
        const shell = yield* threads
          .getThreadShell(member.childThreadId as never)
          .pipe(Effect.orElseSucceed(() => null));
        const cwd = shell?.worktreePath;
        if (cwd === null || cwd === undefined) {
          results.push({
            key: member.key,
            cwd: "",
            exitCode: -1,
            stdout: "",
            stderr: "Member checkout is unavailable.",
          });
          continue;
        }
        const run = yield* runner.value
          .run({
            command: "sh",
            args: ["-c", input.command],
            cwd,
            timeout: "120 seconds",
            outputMode: "truncate",
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (run === undefined) {
          results.push({
            key: member.key,
            cwd,
            exitCode: -1,
            stdout: "",
            stderr: "Verification could not start.",
          });
          continue;
        }
        results.push({
          key: member.key,
          cwd,
          exitCode: run.code ?? -1,
          stdout: run.stdout.slice(-4000),
          stderr: run.stderr.slice(-4000),
        });
      }
      return { swarmId: swarm.id, results };
    }),
  ),
  swarm_status: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { threads, caller } = yield* readCaller();
      const threadId = input.threadId ?? caller?.id;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Pass threadId: this client is not running inside a T3 thread.",
        });
      }
      const { subagents } = yield* threads
        .getThreadRecords(threadId, ["subagents"])
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      const live = new Map(subagents.map((member) => [member.id, member]));
      const registry = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
      const records = registry._tag === "Some" ? yield* registry.value.listForThread(threadId) : [];
      const latest = records
        .filter((record) => record.creationResult !== undefined || record.requestKey === undefined)
        .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
      if (latest !== undefined) {
        return {
          threadId,
          members: latest.members.map((member) => {
            const current = member.taskId === null ? undefined : live.get(member.taskId as never);
            const providerInstanceId = current?.providerInstanceId ?? member.providerInstanceId;
            return {
              taskId: (member.taskId ?? member.key) as never,
              title: member.title,
              status: current?.status ?? member.status,
              childThreadId: (current?.childThreadId ?? member.childThreadId) as never,
              providerInstanceId:
                providerInstanceId === "" ? null : ProviderInstanceId.make(providerInstanceId),
              model: current?.model ?? member.model,
              attempt: member.attempt ?? 0,
              maxAttempts: member.maxAttempts ?? 3,
              retryAfter: member.retryAfter ?? null,
              lastError: member.lastError ?? null,
              maxTurns: latest.maxTurns,
            };
          }),
        };
      }
      return {
        threadId,
        members: subagents
          .filter((member) => member.origin === "app_owned")
          .map((member) => ({
            taskId: member.id,
            title: member.title,
            status: member.status,
            childThreadId: member.childThreadId,
            providerInstanceId: member.providerInstanceId,
            model: member.model,
            attempt: 0,
            maxAttempts: 3,
            retryAfter: null,
            lastError: null,
            maxTurns: null,
          })),
      };
    }),
  ),
  swarm_cancel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threads, caller } = yield* readCaller();
      const threadId = input.threadId ?? caller?.id;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Pass threadId: this client is not running inside a T3 thread.",
        });
      }
      if (caller?.id !== threadId) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the swarm's architect thread can stop its members.",
        });
      }
      const { subagents } = yield* threads
        .getThreadRecords(threadId, ["subagents"])
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      const wanted = new Set(input.taskIds);
      const wantedTask = (taskId: string | null) =>
        wanted.size === 0 || (taskId !== null && wanted.has(taskId as never));
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const candidates = subagents.filter(
        (member) =>
          member.origin === "app_owned" &&
          wantedTask(member.id) &&
          (member.status === "running" || member.status === "pending"),
      );
      const registry = yield* Effect.serviceOption(SwarmRegistry.SwarmRegistry);
      const swarms = registry._tag === "Some" ? yield* registry.value.listForThread(threadId) : [];
      if (registry._tag === "Some" && wanted.size === 0) {
        for (const swarm of swarms) {
          if (swarm.creationInput === undefined || swarm.creationCancelled === true) continue;
          yield* registry.value.replace({ ...swarm, creationCancelled: true });
        }
      }
      const cancelled: Array<(typeof candidates)[number]["id"]> = [];
      for (const member of candidates) {
        yield* service.cancelTask(scope, { taskId: member.id });
        cancelled.push(member.id);
      }
      if (registry._tag === "Some") {
        for (const swarm of swarms) {
          for (const member of swarm.members) {
            if (!wantedTask(member.taskId)) continue;
            if (member.status === "completed" || member.status === "cancelled") continue;
            yield* registry.value.replaceMember(swarm.id, member.key, {
              ...member,
              status: "cancelled",
              autoRetry: false,
              retryAfter: null,
              lastError: "Stopped by user.",
            });
            if (member.taskId !== null && !cancelled.includes(member.taskId as never)) {
              cancelled.push(member.taskId as never);
            }
          }
        }
      }
      return { threadId, cancelled };
    }).pipe(SwarmRegistry.serializeIfAvailable),
  ),
  task_status: McpToolAccess.actsAsCaller(({ taskId }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.taskStatus(scope, taskId);
    }),
  ),
  task_cancel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.cancelTask(scope, input);
    }),
  ),
  t3_workflow_stop: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads } = yield* readCaller();
        return yield* threads.stopWorkflow(input).pipe(
          Effect.as({}),
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code:
                  cause.reason === "unavailable" || cause.reason === "stop-failed"
                    ? "orchestration_error"
                    : "invalid_request",
                message: cause.message,
              }),
          ),
        );
      }),
  ),
  // Claude can start a turn by itself before T3 starts its run, so a live-run check would refuse the mark.
  t3_background_wait: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "t3_background_wait");
      return yield* threads
        .awaitBackgroundTasks({
          threadId: caller.thread.threadId,
          taskIds: input.taskIds,
          awaited: input.waiting ?? true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code:
                  cause.reason === "unmatched"
                    ? "task_not_found"
                    : cause.reason === "unsupported"
                      ? "invalid_request"
                      : "orchestration_error",
                message: cause.message,
              }),
          ),
        );
    }),
  ),
  schedule_task: McpToolAccess.either(
    (input) => input.scheduledTaskId === undefined,
    McpToolAccess.startsThreads(
      () => ({}),
      ({ prompt, schedule, ...input }) =>
        Effect.gen(function* () {
          if (prompt === undefined || schedule === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "A new scheduled task needs `prompt` and `schedule`.",
            });
          }
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* service.scheduleTask(scope, { ...input, prompt, schedule });
        }),
      // A scheduled run starts long after its caller, with nothing to carry the link.
      { refused: "schedule tasks in this environment" },
    ),
    McpToolAccess.writes(
      ({ scheduledTaskId, prompt, title, schedule, enabled, freshSession, bindToCurrentThread }) =>
        Effect.gen(function* () {
          if (scheduledTaskId === undefined) return yield* Effect.die("unreachable");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* service.updateScheduledTask(scope, {
            scheduledTaskId,
            prompt,
            title,
            schedule,
            enabled,
            freshSession,
            bindToCurrentThread,
          });
        }),
    ),
  ),
  list_scheduled_tasks: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.listScheduledTasks(scope, input);
    }),
  ),
  delete_scheduled_task: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.deleteScheduledTask(scope, input);
    }),
  ),
  request_secret: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.requestSecret(scope, input);
    }),
  ),
  create_threads: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.createThreads(scope, input);
    }),
  ),
  t3_thread_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.listThreads(scope, input);
    }),
  ),
  t3_thread_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.readThread(scope, input);
    }),
  ),
  t3_thread_update: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* ThreadMetadataMcpService.ThreadMetadataMcpService;
        return yield* service.update(scope, input);
      }),
  ),
  t3_thread_send: McpToolAccess.afterForwarding(
    McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* service.sendToThread(scope, input);
        }),
    ),
    // There the thread's parent is here, so only this side can make a follow-up a task.
    (input, environmentId, sent) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.followUp(scope, environmentId, input, sent);
      }),
  ),
  t3_thread_wait: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.waitForThread(scope, input);
    }),
  ),
  t3_thread_handoff: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const handoff = yield* ThreadHandoff.ThreadHandoff;
        // An agent only asks: the user confirms in the thread and picks the machine.
        const proposed = yield* handoff
          .propose(scope, {
            environmentId: input.environmentId,
            projectId: input.projectId,
            continuationPrompt: input.continuationPrompt,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code:
                    error.reason === "not_found"
                      ? "thread_not_found"
                      : error.reason === "refused"
                        ? "invalid_request"
                        : "orchestration_error",
                  message: error.message,
                }),
            ),
          );
        return {
          state: "proposed" as const,
          environmentId: proposed.environmentId ?? null,
          label: proposed.label ?? null,
          message: `The user was asked to confirm the move${
            proposed.label === undefined ? "" : ` to ${proposed.label}`
          } in a card. End your turn: the thread moves if they accept and stays here if they decline. Do not ask again.`,
        };
      }),
  ),
  t3_environment_links: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const forwarding = yield* PeerForwarding.PeerForwarding;
      return yield* forwarding.links(scope);
    }),
  ),
  // A link lets every agent here reach the other environment, so it is an
  // environment setting: full access, and never for linked work.
  t3_environment_link: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const requests = yield* PeerLinkRequests.PeerLinkRequests;
      return yield* requests.request(scope, input);
    }),
  ),
  t3_environment_unlink: McpToolAccess.writesEnvironment(({ environmentId }) =>
    Effect.gen(function* () {
      const links = yield* PeerLinks.PeerLinks;
      const result = yield* links
        .unlink(environmentId)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { environmentId, ...result };
    }),
  ),
  t3_thread_interrupt: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        return yield* service.interruptThread(scope, input);
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof OrchestratorToolkit.tools>;

export const layer = McpToolAccess.toLayer(OrchestratorToolkit, handlers);
