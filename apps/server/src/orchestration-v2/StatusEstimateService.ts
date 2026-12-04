import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type ServerSettings,
  type StatusEstimateState,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProjectStore from "./ProjectStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  ACTIVE_RUN_STATUSES,
  isActiveRun,
  isTerminalRunStatus,
} from "./ThreadManagementService.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { forkParked } from "../serverActivation.ts";

/** How long the 100% done state stays visible after a run ends. */
const STATUS_ESTIMATE_DONE_LINGER_MS = 10_000;

const MAX_MESSAGE_CHARS = 500;
const MAX_PLAN_STEPS = 12;
const MAX_RECENT_ITEMS = 14;
const MAX_ITEM_CHARS = 220;
const MAX_SUMMARY_CHARS = 10_000;
/** Estimator calls run at low priority and never fan out across every working thread. */
const MAX_MODEL_CALLS = 2;
const MAX_ESTIMATING_THREADS = 8;

const truncate = (value: string, max: number) => {
  const compact = value
    .slice(0, max * 4)
    .replace(/\s+/g, " ")
    .trim();
  return compact.length <= max ? compact : `${compact.slice(0, max - 1)}…`;
};

/** Milliseconds until the next model call; zero means the turn start call may run now. */
export function statusEstimateWaitMs(input: {
  readonly lastCalledAt: number | null;
  readonly intervalSeconds: number;
  readonly now: number;
}): number {
  if (input.lastCalledAt === null) return 0;
  const intervalMs = Math.max(0, input.intervalSeconds) * 1_000;
  return Math.max(0, input.lastCalledAt + intervalMs - input.now);
}

export function resolveStatusEstimateModelSelection(settings: ServerSettings) {
  return settings.statusEstimateModelSelection ?? settings.textGenerationModelSelection;
}

function messageLine(message: OrchestrationV2ConversationMessage): string {
  const role = message.role === "assistant" ? "Assistant" : "User";
  return `${role}: ${truncate(message.text, MAX_MESSAGE_CHARS)}`;
}

function planLines(plan: OrchestrationV2PlanArtifact): ReadonlyArray<string> {
  if (plan.kind === "todo_list") {
    return plan.steps
      .slice(0, MAX_PLAN_STEPS)
      .map(
        (step) =>
          `${step.status === "completed" ? "[x]" : step.status === "running" ? "[~]" : "[ ]"} ${truncate(step.text, 220)}`,
      );
  }
  return [truncate(plan.markdown, 900)];
}

function itemLine(item: OrchestrationV2TurnItem): string {
  const status = item.status;
  switch (item.type) {
    case "command_execution":
      return `Ran command (${status}): ${truncate(item.input, MAX_ITEM_CHARS)}`;
    case "file_change":
      return `Edited ${truncate(item.fileName, 160)} (${status})`;
    case "file_search":
      return `Searched files (${status}): ${truncate(item.pattern ?? "", 120)}`;
    case "web_search":
      return `Searched the web (${status}): ${truncate(
        item.patterns
          ?.slice(0, 4)
          .map((pattern) => truncate(pattern, 120))
          .join("; ") ?? "",
        120,
      )}`;
    case "todo_list":
      return `Updated the plan (${status}): ${item.steps.filter((step) => step.status === "completed").length}/${item.steps.length} steps done`;
    case "proposed_plan":
      return `Drafted a plan (${status})`;
    case "assistant_message":
      return `Assistant message (${status}): ${truncate(item.text, MAX_ITEM_CHARS)}`;
    case "reasoning":
      // Reasoning can hold sensitive exploratory detail; only its existence matters here.
      return `Reasoning (${status})`;
    case "dynamic_tool":
      return `Tool ${truncate(item.toolName ?? "unknown", MAX_ITEM_CHARS)} (${status})`;
    case "subagent":
      return `Subagent (${status}): ${truncate(item.prompt, MAX_ITEM_CHARS)}`;
    case "error":
      return `Run error: ${truncate(item.failure.message, MAX_ITEM_CHARS)}`;
    default:
      return `${item.type.replaceAll("_", " ")} (${status})`;
  }
}

/**
 * A compact turn description for the estimator model: the request, plan state, recent tool
 * activity and timing, capped so the estimate call stays cheap.
 */
export function buildStatusEstimateSummary(input: {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "plans" | "turnItems"
  >;
  readonly runId: OrchestrationV2Run["id"];
  readonly now: DateTime.Utc;
}): string {
  const run = input.projection.runs.find((candidate) => candidate.id === input.runId);
  if (run === undefined) return "";

  const startedAt = run.startedAt ?? run.requestedAt;
  const elapsedSeconds = Math.max(
    0,
    Math.round((DateTime.toEpochMillis(input.now) - DateTime.toEpochMillis(startedAt)) / 1_000),
  );
  const request = input.projection.messages.find(
    (message) => message.id === run.userMessageId && message.role === "user" && !message.streaming,
  );
  const recentMessages = input.projection.messages
    .filter((message) => !message.streaming && message !== request)
    .slice(-6)
    .map(messageLine);
  const plan = input.projection.plans
    .filter((candidate) => candidate.runId === run.id || candidate.status === "active")
    .at(-1);
  const items = input.projection.turnItems
    .filter((item) => item.runId === run.id)
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .slice(-MAX_RECENT_ITEMS)
    .map(itemLine);

  return [
    `Thread: ${truncate(input.projection.thread.title, 160)}`,
    `Run status: ${run.status}; elapsed ${elapsedSeconds}s`,
    "",
    ...(request === undefined ? [] : ["Request:", messageLine(request), ""]),
    "Recent messages:",
    ...(recentMessages.length > 0 ? recentMessages : ["(none)"]),
    "",
    "Plan:",
    ...(plan === undefined ? ["(none)"] : planLines(plan)),
    "",
    "Recent activity:",
    ...(items.length > 0 ? items : ["(none yet)"]),
  ]
    .join("\n")
    .slice(0, MAX_SUMMARY_CHARS);
}

export class StatusEstimateService extends Context.Service<
  StatusEstimateService,
  {
    readonly get: (threadId: ThreadId) => Effect.Effect<StatusEstimateState | null>;
    readonly subscribe: (threadId: ThreadId) => Stream.Stream<StatusEstimateState>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/orchestration-v2/StatusEstimateService") {}

interface Tracker {
  readonly lastCalledAt: number | null;
  readonly activeRunId: RunId | null;
  readonly state: StatusEstimateState | null;
}

const emptyTracker: Tracker = { lastCalledAt: null, activeRunId: null, state: null };

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;

  const trackers = yield* Ref.make(new Map<ThreadId, Tracker>());
  const hub = yield* PubSub.unbounded<StatusEstimateState>();
  const modelCalls = yield* Semaphore.make(MAX_MODEL_CALLS);

  const readTracker = (threadId: ThreadId): Effect.Effect<Tracker> =>
    Ref.get(trackers).pipe(Effect.map((map) => map.get(threadId) ?? emptyTracker));

  const writeTracker = (
    threadId: ThreadId,
    update: (tracker: Tracker) => Tracker,
  ): Effect.Effect<void> =>
    Ref.update(trackers, (map) => {
      const next = new Map(map);
      next.set(threadId, update(map.get(threadId) ?? emptyTracker));
      return next;
    });

  const publish = (state: StatusEstimateState): Effect.Effect<void> =>
    writeTracker(state.threadId, (tracker) => ({ ...tracker, state })).pipe(
      Effect.andThen(PubSub.publish(hub, state)),
      Effect.asVoid,
    );

  const get = (threadId: ThreadId) => readTracker(threadId).pipe(Effect.map((t) => t.state));

  // Subscribe before reading the snapshot so an update cannot slip between the two.
  const subscribe = (threadId: ThreadId): Stream.Stream<StatusEstimateState> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(hub);
        const latest = yield* get(threadId);
        return Stream.concat(
          latest === null ? Stream.empty : Stream.make(latest),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((state) => state.threadId === threadId),
          ),
        );
      }),
    );

  const publishDone = Effect.fn("StatusEstimateService.publishDone")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const tracker = yield* readTracker(threadId);
    if (tracker.activeRunId !== run.id && tracker.state?.runId !== run.id) return;
    const now = yield* DateTime.now;
    const failed = run.status !== "completed";
    yield* writeTracker(threadId, (current) => ({
      ...current,
      activeRunId: null,
    }));
    yield* publish({
      threadId,
      runId: run.id,
      phase: "done",
      percent: failed ? (tracker.state?.percent ?? 0) : 100,
      status: run.status === "failed" ? "Failed" : failed ? "Stopped" : "Done",
      details: null,
      updatedAt: now,
      expiresAt: DateTime.add(now, { milliseconds: STATUS_ESTIMATE_DONE_LINGER_MS }),
    });
  });

  const estimateOnce = Effect.fn("StatusEstimateService.estimateOnce")(function* (
    threadId: ThreadId,
    settings: ServerSettings,
  ) {
    const loaded = yield* Effect.gen(function* () {
      const active = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
        runStatuses: [...ACTIVE_RUN_STATUSES],
      });
      const run = active.runs.filter(isActiveRun).at(-1);
      if (run === undefined) return null;
      const [ownActivity, ownMessages, requestMessages] = yield* Effect.all(
        [
          orchestrator.getThreadRecords(threadId, ["plans", "turnItems"], {
            turnItemRunId: run.id,
            recentTurnItemLimit: MAX_RECENT_ITEMS,
          }),
          orchestrator.getThreadRecords(threadId, ["messages"], {
            messageRunIds: [run.id],
            recentMessageLimit: 6,
          }),
          orchestrator.getThreadRecords(threadId, ["messages"], {
            messageIds: [run.userMessageId],
          }),
        ],
        { concurrency: 1 },
      );
      const messages = [
        ...requestMessages.messages,
        ...ownMessages.messages.filter((message) => message.id !== run.userMessageId),
      ];
      return {
        run,
        projection: {
          thread: active.thread,
          runs: active.runs,
          messages,
          plans: ownActivity.plans,
          turnItems: ownActivity.turnItems,
        },
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logDebug("status estimate: thread records failed", {
              threadId,
              cause,
            }).pipe(Effect.as(null)),
      ),
    );
    if (loaded === null) return false;
    const { projection, run } = loaded;

    yield* writeTracker(threadId, (tracker) => ({
      ...tracker,
      activeRunId: run.id,
    }));

    const project = yield* projects.get(projection.thread.projectId);
    if (Option.isNone(project)) {
      yield* Effect.logDebug("status estimate: project missing", { threadId });
      return true;
    }
    const cwd = projection.thread.worktreePath ?? project.value.workspaceRoot;
    const now = yield* DateTime.now;
    const summary = buildStatusEstimateSummary({ projection, runId: run.id, now });
    const result = yield* modelCalls.withPermits(1)(
      textGeneration
        .generateStatusEstimate({
          cwd,
          summary,
          instructions: settings.statusEstimatePrompt,
          modelSelection: resolveStatusEstimateModelSelection(settings),
          projectId: projection.thread.projectId,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logDebug("status estimate: model call failed", { threadId, cause }).pipe(
                  Effect.as(null),
                ),
          ),
        ),
    );
    if (result === null) return true;

    yield* publish({
      threadId,
      runId: run.id,
      phase: "estimate",
      percent: Math.round(result.percent),
      status: result.status,
      details: result.details?.trim() || null,
      updatedAt: now,
      expiresAt: null,
    });
    return true;
  });

  const start = Effect.fn("StatusEstimateService.start")(function* () {
    const fibers = yield* FiberMap.make<ThreadId>();
    const activeLoops = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
    const enabled = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.statusEstimateEnabled),
      Effect.orElseSucceed(() => false),
      Effect.flatMap(Ref.make),
    );

    const reconcile = Effect.fn("StatusEstimateService.reconcile")(function* () {
      if (!(yield* Ref.get(enabled))) return;
      const snapshot = yield* orchestrator
        .getShellSnapshot({})
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logDebug("status estimate: shell snapshot failed", { cause }).pipe(
                  Effect.as(null),
                ),
          ),
        );
      if (snapshot === null) return;
      for (const thread of [...snapshot.threads, ...snapshot.archivedThreads]) {
        if (thread.activeRunId !== null) yield* enqueue(thread.id);
      }
    });

    const enqueue = Effect.fn("StatusEstimateService.enqueue")(function* (threadId: ThreadId) {
      const acquired = yield* Ref.modify(activeLoops, (active) =>
        active.has(threadId) || active.size >= MAX_ESTIMATING_THREADS
          ? [false, active]
          : [true, new Set(active).add(threadId)],
      );
      if (!acquired) return;
      yield* FiberMap.run(fibers, threadId, { onlyIfMissing: true })(
        Effect.gen(function* () {
          while (true) {
            const settings = yield* serverSettings.getSettings;
            if (!settings.statusEstimateEnabled) return;
            const tracker = yield* readTracker(threadId);
            const now = DateTime.toEpochMillis(yield* DateTime.now);
            const waitMs = statusEstimateWaitMs({
              lastCalledAt: tracker.lastCalledAt,
              intervalSeconds: settings.statusEstimateIntervalSeconds,
              now,
            });
            if (waitMs > 0) yield* Effect.sleep(Duration.millis(waitMs));
            // Settings may have changed during the wait; never call with stale values.
            const latestSettings = yield* serverSettings.getSettings;
            if (!latestSettings.statusEstimateEnabled) return;
            const active = yield* estimateOnce(threadId, latestSettings);
            if (!active) return;
            const calledAt = DateTime.toEpochMillis(yield* DateTime.now);
            yield* writeTracker(threadId, (current) => ({
              ...current,
              lastCalledAt: calledAt,
            }));
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("status estimate loop failed", { threadId, cause }),
          ),
          Effect.ensuring(
            Ref.update(activeLoops, (current) => {
              const next = new Set(current);
              next.delete(threadId);
              return next;
            }),
          ),
        ),
      );
    });

    const handleEvent = Effect.fn("StatusEstimateService.handleEvent")(function* (
      event: OrchestrationV2DomainEvent,
    ) {
      if (!(yield* Ref.get(enabled))) return;
      if (event.type === "run.updated") {
        const run = event.payload;
        if (isTerminalRunStatus(run.status)) {
          // A cancelled queued run must not stop the loop estimating an earlier active run.
          const tracker = yield* readTracker(run.threadId);
          if (tracker.activeRunId !== run.id && tracker.state?.runId !== run.id) return;
          yield* FiberMap.remove(fibers, run.threadId);
          yield* publishDone(run.threadId, run);
          return;
        }
        if (!isActiveRun(run)) return;
        const tracker = yield* readTracker(run.threadId);
        if (tracker.activeRunId !== run.id) {
          yield* writeTracker(run.threadId, (current) => ({
            ...current,
            activeRunId: run.id,
            // A new turn estimates as soon as it starts, regardless of the previous turn.
            lastCalledAt: null,
          }));
        }
      } else if (
        event.type !== "turn-item.updated" &&
        event.type !== "plan.updated" &&
        event.type !== "message.updated"
      ) {
        return;
      }
      yield* enqueue(event.threadId);
    });

    const stopAll = FiberMap.clear(fibers).pipe(Effect.andThen(Ref.set(activeLoops, new Set())));

    const settingsChanges = yield* serverSettings.subscribeChanges;
    yield* forkParked(
      Stream.runForEach(settingsChanges, (settings) =>
        Ref.set(enabled, settings.statusEstimateEnabled).pipe(
          Effect.andThen(settings.statusEstimateEnabled ? reconcile() : stopAll),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("status estimate settings stream failed", { cause }),
        ),
      ),
    );

    const sweep = Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* Ref.update(trackers, (current) => {
        const next = new Map(current);
        for (const [threadId, tracker] of next) {
          if (
            tracker.state?.phase === "done" &&
            tracker.state.expiresAt !== null &&
            DateTime.toEpochMillis(tracker.state.expiresAt) < DateTime.toEpochMillis(now)
          ) {
            next.delete(threadId);
          }
        }
        return next;
      });
      // Give threads refused by the concurrency cap a slot after a loop frees one.
      yield* reconcile();
    });
    yield* forkParked(sweep.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid));

    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, handleEvent).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("status estimate event stream failed", { cause }),
        ),
      ),
    );

    yield* reconcile();
  });

  return StatusEstimateService.of({ get, subscribe, start });
});

export const layer = Layer.effect(StatusEstimateService, make);
