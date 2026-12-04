import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentAtomList } from "./environmentAtomList";

const swarmSummariesQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:swarm:summaries",
  tag: WS_METHODS.swarmSummaries,
  staleTimeMs: 10_000,
  refreshIntervalMs: 30_000,
});

/** One result per environment in the key's order. */
export const swarmSummariesAtom = environmentAtomList("swarm-summaries", (environmentId) =>
  swarmSummariesQuery({ environmentId, input: {} }),
);
