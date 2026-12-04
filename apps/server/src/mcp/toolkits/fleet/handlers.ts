import {
  FleetStatusResult,
  FleetUpdateInput,
  FleetUpdateResult,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as FleetUpdates from "../../../fleetUpdate/FleetUpdates.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    FleetUpdates.FleetUpdates,
    ThreadManagement.ThreadManagementService,
  ],
};

const environmentField = { environmentId: OrchestratorMcpEnvironmentTarget } as const;

const FleetStatusTool = Tool.make("fleet_status", {
  ...base,
  description:
    "Report this machine's fleet variant, current version, and the latest fork release. Does not change anything.",
  parameters: Schema.Struct({
    ...environmentField,
    tag: Schema.optional(Schema.String),
  }),
  success: FleetStatusResult,
}).annotate(Tool.Readonly, true);

const FleetUpdateTool = Tool.make("fleet_update", {
  ...base,
  description:
    "Update this machine from the fork release feed. Dry run unless confirmed, and requires a full-access operator or client.",
  parameters: Schema.Struct({
    ...environmentField,
    ...FleetUpdateInput.fields,
  }),
  success: FleetUpdateResult,
}).annotate(Tool.Destructive, true);

export const FleetToolkit = Toolkit.make(FleetStatusTool, FleetUpdateTool);

const handlers = {
  fleet_status: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const fleet = yield* FleetUpdates.FleetUpdates;
      return yield* fleet.status(input.tag === undefined ? undefined : { tag: input.tag });
    }),
  ),
  fleet_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const fleet = yield* FleetUpdates.FleetUpdates;
      const { environmentId: _environmentId, ...params } = input;
      void _environmentId;
      return yield* fleet
        .update(params)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof FleetToolkit.tools>;

export const layer = McpToolAccess.toLayer(FleetToolkit, handlers);
