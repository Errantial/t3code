import { useGT } from "gt-react";
import { useRef } from "react";

import {
  STATUS_ESTIMATE_DEFAULT_INTERVAL_SECONDS,
  STATUS_ESTIMATE_MAX_INTERVAL_SECONDS,
  STATUS_ESTIMATE_MIN_INTERVAL_SECONDS,
} from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";

import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useEnvironmentProviders } from "../../state/environments";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { useSettingsScope } from "./SettingsScopeContext";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SettingResetButton,
  SettingsRow,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const INTERVAL_OPTIONS = [
  STATUS_ESTIMATE_MIN_INTERVAL_SECONDS,
  10,
  STATUS_ESTIMATE_DEFAULT_INTERVAL_SECONDS,
  30,
  60,
  120,
  STATUS_ESTIMATE_MAX_INTERVAL_SECONDS,
] as const;

function intervalLabel(seconds: number) {
  return seconds >= 60 ? `${seconds / 60} min` : `${seconds} s`;
}

export function StatusEstimateSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment, connectedEnvironments, target, targets: scopeTargets } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const scopeKey = scopeTargets
    .map((entry) => `${entry.environmentId}:${entry.projectId}`)
    .join(",");
  const mixedPrompt = useScopedSettingsMixed(["statusEstimatePrompt"]);
  const providersByEnvironment = useEnvironmentProviders();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const hasServerTargets = connectedEnvironments.length > 0;
  const effectiveSelection =
    settings.statusEstimateModelSelection ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: serverProviders.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: target?.projectId ?? null,
    selections: [effectiveSelection],
  });
  const selection = resolveAppModelSelectionState(
    { ...settings, textGenerationModelSelection: effectiveSelection },
    targets.providers,
    targets.entries,
  );
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    targets.providers,
    selection.instanceId,
    selection.model,
  );
  const hasProvider = targets.entries.some((entry) => entry.enabled && entry.isAvailable);
  const disabledReason = useScopedModelDisabledReason(settings, targets.entries, true);
  const promptEdited = useRef(false);
  const usesTextGenerationModel = settings.statusEstimateModelSelection === null;

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["statusEstimateEnabled"]}
        {...setting("status-estimate")}
        description={gt`Show a model-written completion estimate above the composer while a thread works. It sends a compact summary of the current turn (request, plan, recent tool activity and messages) to the selected model. The bar is labeled Estimate; it is not measured progress.`}
        control={
          <ScopedSwitch
            settingKeys={["statusEstimateEnabled"]}
            checked={settings.statusEstimateEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ statusEstimateEnabled: Boolean(checked) })
            }
            aria-label={gt`Show status estimates`}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["statusEstimateModelSelection"]}
        {...setting("status-estimate-model")}
        description={
          usesTextGenerationModel
            ? gt`Following the text generation model. Pick a model to estimate with a different one.`
            : gt`The model that writes each status estimate. Keep it cheap and fast.`
        }
        resetAction={
          !usesTextGenerationModel ? (
            <SettingResetButton
              ariaLabel={gt`Use the text generation model`}
              onClick={() => updateSettings({ statusEstimateModelSelection: null })}
            />
          ) : null
        }
        control={
          !hasServerTargets ? (
            <span className="text-sm text-muted-foreground">
              {gt`Connect an environment to choose its estimate model.`}
            </span>
          ) : !hasProvider ? (
            <span className="text-sm text-muted-foreground">
              {gt`No text generation providers available.`}
            </span>
          ) : (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={targets.entries}
              modelOptionsByInstance={modelOptionsByInstance}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              getModelDisabledReason={disabledReason}
              onInstanceModelChange={(instanceId, model) => {
                const reason = disabledReason(instanceId, model);
                if (reason) return;
                updateSettings({
                  statusEstimateModelSelection: resolveAppModelSelectionState(
                    {
                      ...settings,
                      textGenerationModelSelection: pickModelSelection(
                        selection,
                        instanceId,
                        model,
                      ),
                    },
                    targets.providers,
                    targets.entries,
                  ),
                });
              }}
            />
          )
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["statusEstimateIntervalSeconds"]}
        {...setting("status-estimate-interval")}
        description={gt`Minimum seconds between model calls for one running turn. Meaningful changes may wait for the next slot.`}
        control={
          <Select
            value={String(settings.statusEstimateIntervalSeconds)}
            onValueChange={(value) => {
              const seconds = Number(value);
              if (Number.isFinite(seconds)) {
                updateSettings({ statusEstimateIntervalSeconds: seconds });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-36"
              aria-label={gt`Minimum seconds between estimates`}
            >
              <SelectValue>
                {(value: string | null) =>
                  value === null ? undefined : intervalLabel(Number(value))
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {INTERVAL_OPTIONS.map((seconds) => (
                <SelectItem hideIndicator key={seconds} value={String(seconds)}>
                  {intervalLabel(seconds)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["statusEstimateShowPercent"]}
        {...setting("status-estimate-display")}
        description={gt`Which parts of the estimate bar are shown.`}
        control={
          <div className="flex flex-wrap items-center justify-end gap-3 text-sm">
            <label className="flex items-center gap-1.5">
              <ScopedSwitch
                settingKeys={["statusEstimateShowPercent"]}
                checked={settings.statusEstimateShowPercent}
                onCheckedChange={(checked) =>
                  updateSettings({ statusEstimateShowPercent: Boolean(checked) })
                }
                aria-label={gt`Show estimate percent`}
              />
              {gt`Percent`}
            </label>
            <label className="flex items-center gap-1.5">
              <ScopedSwitch
                settingKeys={["statusEstimateShowStatus"]}
                checked={settings.statusEstimateShowStatus}
                onCheckedChange={(checked) =>
                  updateSettings({ statusEstimateShowStatus: Boolean(checked) })
                }
                aria-label={gt`Show estimate status`}
              />
              {gt`Status`}
            </label>
            <label className="flex items-center gap-1.5">
              <ScopedSwitch
                settingKeys={["statusEstimateShowDetails"]}
                checked={settings.statusEstimateShowDetails}
                onCheckedChange={(checked) =>
                  updateSettings({ statusEstimateShowDetails: Boolean(checked) })
                }
                aria-label={gt`Show estimate details`}
              />
              {gt`Details`}
            </label>
          </div>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["statusEstimatePrompt"]}
        {...setting("status-estimate-prompt")}
        description={gt`Optional extra instructions for the estimator model.`}
        resetAction={
          settings.statusEstimatePrompt !== "" ? (
            <SettingResetButton
              ariaLabel={gt`Reset estimate instructions`}
              onClick={() => updateSettings({ statusEstimatePrompt: "" })}
            />
          ) : null
        }
      >
        <div className="mt-3 max-w-2xl pb-3.5">
          <Textarea
            key={`${scopeKey}:${mixedPrompt}:${settings.statusEstimatePrompt}`}
            aria-label={gt`Status estimate instructions`}
            onChange={() => {
              promptEdited.current = true;
            }}
            rows={3}
            defaultValue={mixedPrompt ? "" : settings.statusEstimatePrompt}
            placeholder={
              mixedPrompt
                ? gt`Mixed. Enter instructions to apply to all selected targets.`
                : gt`e.g. This project ships with tests; treat a green test run as almost done.`
            }
            onBlur={(event) => {
              const value = event.target.value.trim();
              if (promptEdited.current && value !== settings.statusEstimatePrompt) {
                updateSettings({ statusEstimatePrompt: value });
              }
              promptEdited.current = false;
            }}
          />
        </div>
      </SettingsRow>
    </>
  );
}
