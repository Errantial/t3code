import type { EnvironmentId, StatusEstimateState } from "@t3tools/contracts";

import type { Thread } from "../../types";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

/**
 * The current thread's model-driven completion estimate. Older servers have no setting or method,
 * so the stream opens only when the environment advertises the setting.
 */
export function useStatusEstimate(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
): StatusEstimateState | null {
  const enabled = useServerConfigs().get(environmentId)?.settings.statusEstimateEnabled === true;
  const { data } = useEnvironmentQuery(
    enabled && thread
      ? orchestrationEnvironment.v2.statusEstimate({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  if (data === null || data === undefined) return null;
  // A new turn starts before its first estimate: hide the previous turn's 100% state.
  const latestRunId = thread?.latestRun?.runId;
  if (latestRunId !== undefined && data.runId !== null && data.runId !== latestRunId) return null;
  return data;
}
