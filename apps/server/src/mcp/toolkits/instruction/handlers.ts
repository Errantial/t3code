import {
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as InstructionService from "../../../instructions/InstructionService.ts";
import type { InstructionStore } from "../../../instructions/InstructionStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const instructionTarget = Schema.Struct({
  provider: Schema.Literals(["codex", "claude", "opencode", "cursor", "custom"]),
  scope: Schema.Literals(["global", "project"]),
  projectId: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  workspaceRoot: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  filename: Schema.optional(Schema.String),
});

const instructionFile = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["sync", "optional"]),
  scope: Schema.Literals(["global", "project"]),
  projectId: Schema.optional(Schema.String),
  title: Schema.String,
  filename: Schema.optional(Schema.String),
  content: Schema.String,
  revision: NonNegativeInt,
  updatedAt: Schema.String,
  updatedBy: Schema.optional(Schema.String),
});

const instructionSync = Schema.Struct({
  id: Schema.String,
  fileId: Schema.String,
  targets: Schema.Array(instructionTarget),
  updatedAt: Schema.String,
});

const projectProfile = Schema.Struct({
  projectId: Schema.String,
  mode: Schema.Literals(["shared", "per-environment"]),
  shared: Schema.Array(Schema.String),
  environments: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  updatedAt: Schema.String,
});

const fileChange = Schema.Struct({
  id: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["sync", "optional"])),
  scope: Schema.optional(Schema.Literals(["global", "project"])),
  projectId: Schema.optional(Schema.String),
  title: TrimmedNonEmptyString,
  filename: Schema.optional(Schema.String),
  content: Schema.String,
  expectedRevision: Schema.optional(NonNegativeInt),
});

const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    InstructionService.InstructionService,
    ThreadManagement.ThreadManagementService,
  ],
};

const environmentField = {
  environmentId: OrchestratorMcpEnvironmentTarget,
} as const;

const ListFilesTool = Tool.make("list_instruction_files", {
  ...base,
  description:
    "List managed instruction files. `kind`: sync files materialize to provider paths; optional files attach to threads.",
  parameters: Schema.Struct({
    ...environmentField,
    kind: Schema.optional(Schema.Literals(["sync", "optional"])),
    scope: Schema.optional(Schema.Literals(["global", "project"])),
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({ files: Schema.Array(instructionFile) }),
}).annotate(Tool.Readonly, true);

const GetFileTool = Tool.make("get_instruction_file", {
  ...base,
  description: "Read one managed instruction file by id.",
  parameters: Schema.Struct({ ...environmentField, id: TrimmedNonEmptyString }),
  success: Schema.Struct({ file: instructionFile }),
}).annotate(Tool.Readonly, true);

const PutFileTool = Tool.make("put_instruction_file", {
  ...base,
  description:
    "Create or replace a managed instruction file. Pass `expectedRevision` from the read to fail on a concurrent edit.",
  parameters: Schema.Struct({ ...environmentField, ...fileChange.fields }),
  success: Schema.Struct({ file: instructionFile }),
}).annotate(Tool.Destructive, true);

const ListSyncsTool = Tool.make("list_instruction_syncs", {
  ...base,
  description: "List instruction sync groups and their materialized targets.",
  parameters: Schema.Struct({ ...environmentField, fileId: Schema.optional(Schema.String) }),
  success: Schema.Struct({ syncs: Schema.Array(instructionSync) }),
}).annotate(Tool.Readonly, true);

const SetSyncTool = Tool.make("set_instruction_sync", {
  ...base,
  description:
    "Set a file's sync targets. Targets name a provider, scope, optional environment, workspace root, and filename or path.",
  parameters: Schema.Struct({
    ...environmentField,
    id: Schema.optional(Schema.String),
    fileId: TrimmedNonEmptyString,
    targets: Schema.Array(instructionTarget),
  }),
  success: Schema.Struct({ sync: instructionSync }),
}).annotate(Tool.Destructive, true);

const RemoveSyncTool = Tool.make("remove_instruction_sync", {
  ...base,
  description: "Remove a sync group by id.",
  parameters: Schema.Struct({ ...environmentField, id: TrimmedNonEmptyString }),
  success: Schema.Struct({ removed: Schema.Boolean }),
}).annotate(Tool.Destructive, true);

const ListOptionalTool = Tool.make("list_optional_instruction_files", {
  ...base,
  description: "List optional role/context files that can attach to a thread.",
  parameters: Schema.Struct({ ...environmentField, projectId: Schema.optional(ProjectId) }),
  success: Schema.Struct({ files: Schema.Array(instructionFile) }),
}).annotate(Tool.Readonly, true);

const AttachOptionalTool = Tool.make("attach_optional_instructions", {
  ...base,
  description: "Attach optional instruction files to a thread for its later turns.",
  parameters: Schema.Struct({
    ...environmentField,
    threadId: ThreadId,
    fileIds: Schema.Array(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ threadId: ThreadId, fileIds: Schema.Array(Schema.String) }),
}).annotate(Tool.Destructive, true);

const DetachOptionalTool = Tool.make("detach_optional_instructions", {
  ...base,
  description: "Detach optional instruction files from a thread.",
  parameters: Schema.Struct({
    ...environmentField,
    threadId: ThreadId,
    fileIds: Schema.Array(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ threadId: ThreadId, fileIds: Schema.Array(Schema.String) }),
}).annotate(Tool.Destructive, true);

const GetProfileTool = Tool.make("get_project_instruction_profile", {
  ...base,
  description:
    "Read a project's instruction profile: one shared file set, or a per-environment selection.",
  parameters: Schema.Struct({ ...environmentField, projectId: ProjectId }),
  success: Schema.Struct({ profile: projectProfile }),
}).annotate(Tool.Readonly, true);

const SetProfileTool = Tool.make("set_project_instruction_profile", {
  ...base,
  description:
    "Set a project's instruction profile. `shared` applies to every environment; `environments` maps environment id to file ids.",
  parameters: Schema.Struct({
    ...environmentField,
    projectId: ProjectId,
    mode: Schema.Literals(["shared", "per-environment"]),
    shared: Schema.optional(Schema.Array(Schema.String)),
    environments: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  }),
  success: Schema.Struct({ profile: projectProfile }),
}).annotate(Tool.Destructive, true);

const MaterializeTool = Tool.make("materialize_instruction_files", {
  ...base,
  description:
    "Rewrite every sync target from the managed files. A target edited since its last write is a conflict and is left alone unless `force`.",
  parameters: Schema.Struct({
    ...environmentField,
    force: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    written: Schema.Array(Schema.Struct({ fileId: Schema.String, path: Schema.String })),
    conflicts: Schema.Array(Schema.Struct({ fileId: Schema.String, path: Schema.String })),
  }),
}).annotate(Tool.Destructive, true);

export const InstructionToolkit = Toolkit.make(
  ListFilesTool,
  GetFileTool,
  PutFileTool,
  ListSyncsTool,
  SetSyncTool,
  RemoveSyncTool,
  ListOptionalTool,
  AttachOptionalTool,
  DetachOptionalTool,
  GetProfileTool,
  SetProfileTool,
  MaterializeTool,
);

const store: Effect.Effect<InstructionStore, never, InstructionService.InstructionService> =
  Effect.gen(function* () {
    return (yield* InstructionService.InstructionService).store;
  });

const failure = (error: unknown) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: error instanceof Error ? error.message : String(error),
  });

const handlers = {
  list_instruction_files: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      const files = instructions
        .snapshot()
        .files.filter(
          (file) =>
            (input.kind === undefined || file.kind === input.kind) &&
            (input.scope === undefined || file.scope === input.scope) &&
            (input.projectId === undefined || file.projectId === input.projectId),
        );
      return { files };
    }),
  ),
  get_instruction_file: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      const file = instructions.snapshot().files.find((candidate) => candidate.id === input.id);
      if (file === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Instruction file ${input.id} does not exist.`,
        });
      return { file };
    }),
  ),
  put_instruction_file: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return {
        file: yield* Effect.try({
          try: () => instructions.putFile(input as never),
          catch: failure,
        }),
      };
    }),
  ),
  list_instruction_syncs: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return {
        syncs: instructions
          .snapshot()
          .syncs.filter((sync) => input.fileId === undefined || sync.fileId === input.fileId),
      };
    }),
  ),
  set_instruction_sync: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return {
        sync: yield* Effect.try({
          try: () => instructions.setSync(input as never),
          catch: failure,
        }),
      };
    }),
  ),
  remove_instruction_sync: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      yield* Effect.try({ try: () => instructions.removeSync(input.id), catch: failure });
      return { removed: true };
    }),
  ),
  list_optional_instruction_files: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return {
        files: instructions
          .snapshot()
          .files.filter(
            (file) =>
              file.kind === "optional" &&
              (input.projectId === undefined || file.projectId === input.projectId),
          ),
      };
    }),
  ),
  attach_optional_instructions: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      const current = instructions.threadAttachments(input.threadId);
      return {
        threadId: input.threadId,
        fileIds: instructions.setThreadAttachments(input.threadId, [...current, ...input.fileIds]),
      };
    }),
  ),
  detach_optional_instructions: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      const removed = new Set(input.fileIds);
      return {
        threadId: input.threadId,
        fileIds: instructions.setThreadAttachments(
          input.threadId,
          instructions.threadAttachments(input.threadId).filter((id) => !removed.has(id)),
        ),
      };
    }),
  ),
  get_project_instruction_profile: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return { profile: instructions.profile(input.projectId) };
    }),
  ),
  set_project_instruction_profile: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      const { environmentId: _environmentId, ...params } = input;
      void _environmentId;
      return { profile: instructions.setProfile(params as never) };
    }),
  ),
  materialize_instruction_files: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const instructions = yield* store;
      return instructions.materializeAll({ force: input.force === true });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof InstructionToolkit.tools>;

export const layer = McpToolAccess.toLayer(InstructionToolkit, handlers);
