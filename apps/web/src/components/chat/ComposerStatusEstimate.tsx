import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { StatusEstimateBar, type StatusEstimateDisplaySettings } from "./StatusEstimateBar";
import { useStatusEstimate } from "./useStatusEstimate";

export function ComposerStatusEstimate(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly activeRunId: RunId | null | undefined;
  readonly settings: StatusEstimateDisplaySettings;
}) {
  const state = useStatusEstimate(props.environmentId, props.threadId, props.activeRunId);
  const update = useUpdateEnvironmentSettings(props.environmentId);
  const canUpdate = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  return state === null ? null : (
    <StatusEstimateBar
      state={state}
      settings={props.settings}
      onDisable={canUpdate ? () => update({ statusEstimateEnabled: false }) : undefined}
    />
  );
}
