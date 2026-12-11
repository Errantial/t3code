import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";
import { UsageSummaryInput } from "./usage.ts";

export const CliproxyUsageInput = Schema.Struct({
  sinceDay: UsageSummaryInput.fields.sinceDay,
  untilDay: UsageSummaryInput.fields.untilDay,
  timeZone: UsageSummaryInput.fields.timeZone,
  sinceTime: UsageSummaryInput.fields.sinceTime,
  untilTime: UsageSummaryInput.fields.untilTime,
});
export type CliproxyUsageInput = typeof CliproxyUsageInput.Type;

export const CliproxyRoute = Schema.Literals([
  "go",
  "nano",
  "rl",
  "ablit",
  "lfm",
  "codex",
  "claude",
  "antigravity",
  "other",
]);
export type CliproxyRoute = typeof CliproxyRoute.Type;

export const CliproxyCounts = Schema.Struct({
  success: NonNegativeInt,
  failed: NonNegativeInt,
  input: NonNegativeInt,
  output: NonNegativeInt,
  cached: NonNegativeInt,
  reasoning: NonNegativeInt,
});
export type CliproxyCounts = typeof CliproxyCounts.Type;

const CliproxyModelUsage = Schema.Struct({
  model: Schema.String,
  lastUsed: NonNegativeInt,
  counts: CliproxyCounts,
});
export type CliproxyModelUsage = typeof CliproxyModelUsage.Type;

const CliproxyQuota = Schema.Struct({ usedPercent: Schema.Number, observedAt: NonNegativeInt });

export const CliproxyAccount = Schema.Struct({
  id: Schema.String,
  fingerprint: Schema.NullOr(Schema.String),
  route: CliproxyRoute,
  label: Schema.NullOr(Schema.String),
  keyNumber: Schema.NullOr(NonNegativeInt),
  keySuffix: Schema.NullOr(Schema.String),
  quota: Schema.NullOr(CliproxyQuota),
});
export type CliproxyAccount = typeof CliproxyAccount.Type;

const CliproxyAccountUsage = Schema.Struct({
  ...CliproxyAccount.fields,
  models: Schema.Array(CliproxyModelUsage),
});
export type CliproxyAccountUsage = typeof CliproxyAccountUsage.Type;

const CliproxyUsageIssue = Schema.Literals([
  "unconfigured",
  "invalid-config",
  "starting",
  "unreachable",
  "unauthorized",
  "unsupported",
  "disabled",
  "invalid-data",
  "storage",
]);
export type CliproxyUsageIssue = typeof CliproxyUsageIssue.Type;

export const CliproxyUsageResult = Schema.Struct({
  status: Schema.Literals(["available", "stale", "unavailable"]),
  issue: Schema.NullOr(CliproxyUsageIssue),
  checkedAt: Schema.NullOr(NonNegativeInt),
  earliestSample: Schema.NullOr(NonNegativeInt),
  incomplete: Schema.Boolean,
  accounts: Schema.Array(CliproxyAccountUsage),
});
export type CliproxyUsageResult = typeof CliproxyUsageResult.Type;
