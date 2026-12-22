import {
  OrchestrationV2WorkflowAgent,
  OrchestrationV2WorkflowPhase,
  type OrchestrationV2SubagentWorkflow,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The RPC the plugin registers to stop one run. */
export const WORKFLOW_STOP_RPC = { rpcID: "ultracode", method: "stop" } as const;

/**
 * What a workflow plugin's tool reports in `metadata.workflow`, on progress and on its result. The run has its own
 * session, which never runs a model, and each agent is a child session of it. The protocol marker keeps another
 * plugin's `workflow` metadata an ordinary tool call.
 */
const OpenCodeWorkflow = Schema.Struct({
  protocol: Schema.Literal("ultracode/1"),
  runId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  status: Schema.Literals(["running", "completed", "failed", "stopped"]),
  scriptPath: Schema.String,
  sessionID: Schema.String,
  phases: Schema.Array(OrchestrationV2WorkflowPhase),
  agents: Schema.Array(
    Schema.Struct({
      ...OrchestrationV2WorkflowAgent.fields,
      sessionID: Schema.optional(Schema.String),
    }),
  ),
  totalTokens: OrchestrationV2WorkflowAgent.fields.totalTokens,
  toolCalls: OrchestrationV2WorkflowAgent.fields.toolCalls,
  durationMs: OrchestrationV2WorkflowAgent.fields.durationMs,
});
export type OpenCodeWorkflow = typeof OpenCodeWorkflow.Type;

const decode = Schema.decodeUnknownOption(Schema.Struct({ workflow: OpenCodeWorkflow }));

export const openCodeWorkflow = (metadata: unknown): OpenCodeWorkflow | undefined =>
  Option.getOrUndefined(decode(metadata))?.workflow;

export const toSubagentWorkflow = (
  { name, runId, scriptPath, phases, agents, totalTokens, toolCalls, durationMs }: OpenCodeWorkflow,
  threadIdOf: (sessionId: string) => ThreadId,
): OrchestrationV2SubagentWorkflow => ({
  name,
  runHandles: { runId, scriptPath },
  phases,
  agents: agents.map(({ sessionID, ...agent }) =>
    sessionID === undefined
      ? agent
      : { ...agent, agentId: sessionID, childThreadId: threadIdOf(sessionID) },
  ),
  ...(totalTokens === undefined ? {} : { totalTokens }),
  ...(toolCalls === undefined ? {} : { toolCalls }),
  ...(durationMs === undefined ? {} : { durationMs }),
});
