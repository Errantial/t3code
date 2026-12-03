import {
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { dispatchFailure, newCommandId, readThread } from "../../threadAccess.ts";

const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
};

const environmentField = {
  environmentId: OrchestratorMcpEnvironmentTarget,
} as const;

const SaveThreadTool = Tool.make("save_thread", {
  ...base,
  description: "Save a thread so it appears in the Saved list. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    ...environmentField,
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    saved: Schema.Boolean,
    sequence: NonNegativeInt,
  }),
}).annotate(Tool.Destructive, true);

const UnsaveThreadTool = Tool.make("unsave_thread", {
  ...base,
  description: "Remove a thread from the Saved list. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    ...environmentField,
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    saved: Schema.Boolean,
    sequence: NonNegativeInt,
  }),
}).annotate(Tool.Destructive, true);

const ListSavedThreadsTool = Tool.make("list_saved_threads", {
  ...base,
  description: "List saved threads, newest saved first. Pages with `cursor` and `limit`.",
  parameters: Schema.Struct({
    ...environmentField,
    projectId: Schema.optional(ProjectId),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        projectId: ProjectId,
        title: Schema.String,
        savedAt: Schema.String,
        link: Schema.optional(Schema.String),
      }),
    ),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
}).annotate(Tool.Readonly, true);

export const SavedToolkit = Toolkit.make(SaveThreadTool, UnsaveThreadTool, ListSavedThreadsTool);

const handlers = {
  save_thread: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, projection } = yield* readThread(input.threadId);
        const result = yield* threads
          .dispatch({
            type: "thread.metadata.update",
            threadId: projection.thread.id,
            commandId: yield* newCommandId(),
            savedAt: DateTime.formatIso(yield* DateTime.now),
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { threadId: projection.thread.id, saved: true, sequence: result.sequence };
      }),
  ),
  unsave_thread: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, projection } = yield* readThread(input.threadId);
        const result = yield* threads
          .dispatch({
            type: "thread.metadata.update",
            threadId: projection.thread.id,
            commandId: yield* newCommandId(),
            savedAt: null,
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { threadId: projection.thread.id, saved: false, sequence: result.sequence };
      }),
  ),
  list_saved_threads: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const snapshot = yield* threads.getShellSnapshot({ location: "active" }).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: error.message,
            }),
        ),
      );
      const saved = snapshot.threads
        .filter(
          (thread) =>
            thread.deletedAt === null &&
            thread.savedAt != null &&
            (input.projectId === undefined || thread.projectId === input.projectId),
        )
        .sort((left, right) =>
          String(right.savedAt ?? "").localeCompare(String(left.savedAt ?? "")),
        );
      const offset = input.cursor ?? 0;
      const limit = input.limit ?? 20;
      const page = saved.slice(offset, offset + limit);
      return {
        threads: page.map((thread) => ({
          threadId: thread.id,
          projectId: thread.projectId,
          title: thread.title,
          savedAt: DateTime.formatIso(thread.savedAt!),
          link: McpInvocationContext.threadLinkFor(scope, thread.id, thread.title),
        })),
        nextCursor: offset + limit < saved.length ? offset + limit : null,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SavedToolkit.tools>;

export const layer = McpToolAccess.toLayer(SavedToolkit, handlers);
