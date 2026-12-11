import { EnvironmentId, type CliproxyAccountUsage } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { CliproxyEnvironmentUsage } from "../../state/cliproxyUsage";
import { mergeCliproxyFleet } from "./cliproxyFleetUsage";

it("merges known credentials across machines without merging identical local labels or fingerprints from other routes", () => {
  const account = (
    id: string,
    fingerprint: string | null,
    route: CliproxyAccountUsage["route"] = "go",
  ): CliproxyAccountUsage => ({
    id,
    route,
    fingerprint,
    label: null,
    keyNumber: 1,
    keySuffix: "1234",
    quota: null,
    models: [
      {
        model: "kimi-k2",
        lastUsed: 100,
        counts: { success: 2, failed: 1, input: 20, output: 12, cached: 1, reasoning: 3 },
      },
    ],
  });
  const machine = (name: string, accounts: CliproxyAccountUsage[]): CliproxyEnvironmentUsage => ({
    id: EnvironmentId.make(name),
    label: name,
    status: "answered",
    result: {
      status: "available",
      issue: null,
      checkedAt: 100,
      earliestSample: 100,
      incomplete: false,
      accounts,
    },
  });
  const fleet = mergeCliproxyFleet([
    machine("server1", [account("a", "same"), account("local-1", null)]),
    machine("server2", [
      account("b", "same"),
      account("local-1", null),
      account("c", "same", "nano"),
    ]),
  ]);
  expect(fleet.accounts).toHaveLength(4);
  expect(
    fleet.accounts.find(({ machines }) => machines.length === 2)?.models[0]?.counts.success,
  ).toBe(4);
  expect(fleet.machines.map(({ counts }) => counts.failed)).toEqual([2, 3]);
  expect(fleet.fleet).toMatchObject({
    success: 10,
    failed: 5,
    input: 100,
    output: 60,
    cached: 5,
    reasoning: 15,
  });
});
