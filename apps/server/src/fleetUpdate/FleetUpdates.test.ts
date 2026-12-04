import { EnvironmentId, type ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { fleetMachineStatus } from "./FleetUpdates.ts";

function descriptor(
  overrides: Partial<ExecutionEnvironmentDescriptor> = {},
): ExecutionEnvironmentDescriptor {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    label: "Machine",
    platform: { os: "linux", arch: "arm64" },
    serverVersion: "0.1.13-v1.3.0",
    capabilities: { serverSelfUpdate: "boot-service" },
    ...overrides,
  } as ExecutionEnvironmentDescriptor;
}

describe("fleetMachineStatus", () => {
  it("drives a Linux background service from a fork release archive", () => {
    expect(fleetMachineStatus(descriptor())).toMatchObject({
      variant: "linux-service",
      updateSupported: true,
    });
  });

  it("uses the desktop updater only when the app advertises it", () => {
    expect(
      fleetMachineStatus(
        descriptor({
          platform: { os: "windows", arch: "x64" },
          capabilities: { serverSelfUpdate: "desktop-managed", desktopAppUpdate: true },
        }),
      ),
    ).toMatchObject({ variant: "windows-desktop", updateSupported: true });
    expect(
      fleetMachineStatus(
        descriptor({
          platform: { os: "windows", arch: "x64" },
          capabilities: { serverSelfUpdate: "desktop-managed" },
        }),
      ),
    ).toMatchObject({ variant: "windows-desktop", updateSupported: false });
  });

  it("reports a manual service as unable to install a fleet release", () => {
    expect(fleetMachineStatus(descriptor({ capabilities: {} }))).toMatchObject({
      variant: "manual",
      updateSupported: false,
    });
  });
});
