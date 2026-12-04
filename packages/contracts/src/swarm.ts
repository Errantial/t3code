import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/** One architect thread's recorded swarms, for the sidebar chip. */
export const SwarmSummary = Schema.Struct({
  architectThreadId: ThreadId,
  /** Members still running, queued, or waiting to retry. */
  active: Schema.Number,
  total: Schema.Number,
});
export type SwarmSummary = typeof SwarmSummary.Type;

export const SwarmSummariesResult = Schema.Struct({
  summaries: Schema.Array(SwarmSummary),
});
export type SwarmSummariesResult = typeof SwarmSummariesResult.Type;
