import {
  AuthEnvironmentMaintainScope,
  type FleetStatusResult,
  type FleetUpdateResult,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentsWithScope } from "~/state/session";
import {
  fleetStatusCommand,
  fleetUpdateCommand,
  type FleetUpdateTarget,
} from "~/state/fleetUpdates";
import { useAtomCommand } from "~/state/use-atom-command";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

interface RowState {
  readonly status?: FleetStatusResult | undefined;
  readonly statusError?: string | undefined;
  readonly result?: FleetUpdateResult | undefined;
  readonly updateError?: string | undefined;
}

function failureMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  return String(value);
}

export function FleetUpdatesSettings() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const canMaintain = useEnvironmentsWithScope(environments, AuthEnvironmentMaintainScope);
  const statusCommand = useAtomCommand(fleetStatusCommand, { reportFailure: false });
  const updateCommand = useAtomCommand(fleetUpdateCommand, { reportFailure: false });
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [refreshToken, setRefreshToken] = useState(0);
  const ids = environmentIdsKey(environments.map((environment) => environment.environmentId));

  const variantLabel = (variant: FleetStatusResult["machine"]["variant"]) => {
    switch (variant) {
      case "windows-desktop":
        return gt`Windows desktop`;
      case "linux-service":
        return gt`Linux service`;
      default:
        return gt`Manual update`;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fleet status is an RPC per environment; there is no atom for it.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const entries = await Promise.all(
        // oxlint-disable-next-line react/exhaustive-effect-dependencies -- useEnvironments returns a new array each render; ids is its stable key.
        environments.map(async (environment) => {
          const result = await statusCommand({ environmentId: environment.environmentId });
          return [String(environment.environmentId), result] as const;
        }),
      );
      if (cancelled) return;
      setRows((previous) => {
        const next = { ...previous };
        for (const [environmentId, result] of entries) {
          next[environmentId] =
            result._tag === "Success"
              ? { ...next[environmentId], status: result.value, statusError: undefined }
              : {
                  ...next[environmentId],
                  statusError: failureMessage(squashAtomCommandFailure(result)),
                };
        }
        return next;
      });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [ids, refreshToken]);

  const machineRows = environments.map((environment) => {
    const row = rows[String(environment.environmentId)] ?? {};
    return { environment, row };
  });
  const release = machineRows
    .map(({ row }) => row.status?.release)
    .find(
      (candidate): candidate is NonNullable<typeof candidate> =>
        candidate !== null && candidate !== undefined,
    );
  const releaseError = machineRows
    .map(({ row }) => row.statusError ?? row.status?.releaseError)
    .find((error) => error !== undefined);
  const eligible = machineRows
    .filter(
      ({ environment, row }) =>
        canMaintain.has(environment.environmentId) &&
        environment.connection.phase === "connected" &&
        row.status !== undefined &&
        row.status.machine.updateSupported &&
        release !== undefined &&
        row.status.machine.currentVersion !== release.version,
    )
    .map(({ environment }) => environment);

  const updateMachines = async (targets: ReadonlyArray<(typeof environments)[number]>) => {
    if (release === undefined || targets.length === 0) return;
    const labels = targets.map((target) => target.label).join(", ");
    const targetVersion = release.version;
    const confirmed = await requestConfirmDialog(
      targets.length === 1
        ? gt`Update ${labels} from ${rows[String(targets[0]!.environmentId)]?.status?.machine.currentVersion ?? "its current version"} to ${release.version}? T3 will restart there.`
        : gt`Update ${{ count: targets.length }} machines (${{ labels }}) to ${{ targetVersion }}? Each T3 will restart and interrupt running threads.`,
    );
    if (confirmed !== true) return;
    const idsToRun = new Set(targets.map((target) => String(target.environmentId)));
    setBusyIds(idsToRun);
    for (const environment of targets) {
      const environmentId = environment.environmentId;
      const key = String(environmentId);
      const next = await updateCommand({
        environmentId,
        tag: release.tag,
        dryRun: false,
        confirm: true,
      } satisfies FleetUpdateTarget);
      setRows((previous) => ({
        ...previous,
        [key]:
          next._tag === "Success"
            ? { ...previous[key], result: next.value, updateError: undefined }
            : { ...previous[key], updateError: failureMessage(squashAtomCommandFailure(next)) },
      }));
      if (
        next._tag !== "Success" ||
        next.value.action === "failed" ||
        next.value.action === "unsupported"
      ) {
        break;
      }
    }
    setBusyIds(new Set());
    setRefreshToken((token) => token + 1);
  };

  return (
    <SettingsSection id="fleet" title={gt`Fleet updates`}>
      <SettingsRow
        id="fleet-release"
        title={gt`Release`}
        description={
          release === undefined
            ? (releaseError ??
              (machineRows.length === 0
                ? gt`Connect an environment to check for updates.`
                : gt`Checking the latest t3onsteroids release…`))
            : gt`${release.tag} · ${release.version}`
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busyIds.size > 0}
            onClick={() => setRefreshToken((token) => token + 1)}
          >
            {gt`Refresh`}
          </Button>
        }
      />
      {machineRows.map(({ environment, row }) => {
        const machine = row.status?.machine;
        const key = String(environment.environmentId);
        const connected = environment.connection.phase === "connected";
        const current = machine?.currentVersion ?? "unknown";
        const upToDate =
          machine !== undefined && release !== undefined && current === release.version;
        const busy = busyIds.has(key);
        const description =
          machine === undefined
            ? (row.statusError ?? (connected ? gt`Checking…` : gt`Offline`))
            : gt`${machine.platform} · ${variantLabel(machine.variant)} · ${current}${
                release === undefined
                  ? ""
                  : upToDate
                    ? gt` · up to date`
                    : gt` → ${release.version}`
              }${machine.updateSupported ? "" : gt` · ${machine.reason ?? "cannot update itself"}`}`;
        return (
          <SettingsRow
            id={`fleet-${key}`}
            key={key}
            title={environment.label}
            description={
              <>
                {description}
                {row.result === undefined ? null : (
                  <>
                    <br />
                    {row.result.action === "accepted"
                      ? gt`Update accepted; the machine is restarting.`
                      : row.result.action === "failed"
                        ? gt`Update failed: ${row.result.reason ?? "unknown error"}`
                        : row.result.action === "current"
                          ? gt`Already on the target release.`
                          : gt`Plan: ${row.result.action}.`}
                  </>
                )}
                {row.updateError === undefined ? null : (
                  <>
                    <br />
                    {gt`Update failed: ${row.updateError}`}
                  </>
                )}
              </>
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busy ||
                  !connected ||
                  !canMaintain.has(environment.environmentId) ||
                  machine === undefined ||
                  !machine.updateSupported ||
                  upToDate ||
                  release === undefined
                }
                onClick={() => void updateMachines([environment])}
              >
                {busy ? gt`Updating…` : gt`Update`}
              </Button>
            }
          />
        );
      })}
      {eligible.length > 1 ? (
        <SettingsRow
          id="fleet-all"
          title={gt`All machines`}
          description={gt`Update ${{ count: eligible.length }} machines to the same release, one at a time. The batch stops if an update fails.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busyIds.size > 0}
              onClick={() => void updateMachines(eligible)}
            >
              {gt`Update all`}
            </Button>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
