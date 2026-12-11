import type { CliproxyAccountUsage, CliproxyCounts, CliproxyModelUsage } from "@t3tools/contracts";
import type { CliproxyEnvironmentUsage } from "../../state/cliproxyUsage";

function emptyCounts(): CliproxyCounts {
  return { success: 0, failed: 0, input: 0, output: 0, cached: 0, reasoning: 0 };
}

function add(left: CliproxyCounts, right: CliproxyCounts): CliproxyCounts {
  return {
    success: left.success + right.success,
    failed: left.failed + right.failed,
    input: left.input + right.input,
    output: left.output + right.output,
    cached: left.cached + right.cached,
    reasoning: left.reasoning + right.reasoning,
  };
}

export function mergeCliproxyFleet(environments: readonly CliproxyEnvironmentUsage[]) {
  const groups = new Map<
    string,
    {
      account: CliproxyAccountUsage;
      machines: Map<string, CliproxyEnvironmentUsage>;
      models: Map<string, CliproxyModelUsage>;
      counts: CliproxyCounts;
      lastUsed: number | null;
    }
  >();
  let fleet = emptyCounts();
  const machines = environments.map((environment) => {
    let counts = emptyCounts();
    for (const account of environment.result?.accounts ?? []) {
      const identity =
        account.fingerprint === null ? [environment.id, account.id] : [account.fingerprint];
      const key = JSON.stringify([account.route, ...identity]);
      let group = groups.get(key);
      if (!group) {
        group = {
          account,
          machines: new Map(),
          models: new Map(),
          counts: emptyCounts(),
          lastUsed: null,
        };
        groups.set(key, group);
      }
      if (
        account.quota &&
        (!group.account.quota || account.quota.observedAt > group.account.quota.observedAt)
      ) {
        group.account = account;
      }
      group.machines.set(environment.id, environment);
      for (const model of account.models) {
        const previous = group.models.get(model.model);
        group.models.set(
          model.model,
          previous
            ? {
                model: model.model,
                counts: add(previous.counts, model.counts),
                lastUsed: Math.max(previous.lastUsed, model.lastUsed),
              }
            : model,
        );
        group.lastUsed = Math.max(group.lastUsed ?? 0, model.lastUsed);
        group.counts = add(group.counts, model.counts);
        counts = add(counts, model.counts);
      }
    }
    fleet = add(fleet, counts);
    return { ...environment, counts };
  });
  const accounts = [...groups].map(([key, row]) => ({
    ...row,
    key,
    machines: [...row.machines.values()],
    models: [...row.models.values()].sort((a, b) => b.lastUsed - a.lastUsed),
  }));
  return { fleet, machines, accounts };
}
