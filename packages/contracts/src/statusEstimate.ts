import * as Schema from "effect/Schema";

import { RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Bounds for the minimum time between two status estimate model calls. */
export const STATUS_ESTIMATE_MIN_INTERVAL_SECONDS = 5;
export const STATUS_ESTIMATE_MAX_INTERVAL_SECONDS = 300;
export const STATUS_ESTIMATE_DEFAULT_INTERVAL_SECONDS = 15;

export const StatusEstimatePercent = Schema.Number.check(
  Schema.isBetween({ minimum: 0, maximum: 100 }),
);
export type StatusEstimatePercent = typeof StatusEstimatePercent.Type;

/** Strict JSON the estimator model must return. Invalid output keeps the previous estimate. */
export const StatusEstimateOutput = Schema.Struct({
  percent: StatusEstimatePercent,
  status: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  details: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type StatusEstimateOutput = typeof StatusEstimateOutput.Type;

export const StatusEstimatePhase = Schema.Literals(["estimate", "done"]);
export type StatusEstimatePhase = typeof StatusEstimatePhase.Type;

/** One thread's latest model estimate, streamed to clients while a turn is active. */
export const StatusEstimateState = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  phase: StatusEstimatePhase,
  percent: StatusEstimatePercent,
  status: Schema.String.check(Schema.isMaxLength(200)),
  details: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000))),
  updatedAt: Schema.DateTimeUtc,
  /** Set on the short-lived 100% done state so clients can fade it out. */
  expiresAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type StatusEstimateState = typeof StatusEstimateState.Type;

export const StatusEstimateSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type StatusEstimateSubscribeInput = typeof StatusEstimateSubscribeInput.Type;
