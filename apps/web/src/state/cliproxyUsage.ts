import { useAtomValue } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  type CliproxyUsageInput,
  type CliproxyUsageResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export interface CliproxyEnvironmentUsage {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly status: "disconnected" | "pending" | "restricted" | "failed" | "answered";
  readonly result: CliproxyUsageResult | null;
}

const usageAtom = Atom.family((key: string) =>
  Atom.make((get): readonly CliproxyEnvironmentUsage[] => {
    const input = JSON.parse(key) as CliproxyUsageInput;
    return [...get(environmentPresentations.presentationsAtom)].map(([id, presentation]) => {
      const base = { id, label: presentation.entry.target.label, result: null };
      if (presentation.connection.phase !== "connected") return { ...base, status: "disconnected" };
      const session = get(environmentSession.sessionStateAtom(id));
      if (!sessionHasScope(session, AuthDiagnosticsReadScope)) {
        return { ...base, status: session._tag === "Initial" ? "pending" : "restricted" };
      }
      const query = get(serverEnvironment.cliproxyUsage({ environmentId: id, input }));
      switch (query._tag) {
        case "Initial":
          return { ...base, status: "pending" };
        case "Failure":
          return { ...base, status: "failed" };
        case "Success":
          return { ...base, status: "answered", result: query.value };
      }
    });
  }).pipe(Atom.withLabel("web-usage:cliproxy-environments")),
);

export function useCliproxyUsage(input: CliproxyUsageInput) {
  return useAtomValue(usageAtom(JSON.stringify(windowInput(input))));
}

function windowInput({ sinceDay, untilDay, timeZone, sinceTime, untilTime }: CliproxyUsageInput) {
  return { sinceDay, untilDay, timeZone, sinceTime, untilTime };
}

export function refreshCliproxyUsage(
  input: CliproxyUsageInput,
  environments: readonly CliproxyEnvironmentUsage[],
) {
  const queryInput = windowInput(input);
  for (const { id, status } of environments) {
    if (status === "answered" || status === "failed") {
      appAtomRegistry.refresh(
        serverEnvironment.cliproxyUsage({ environmentId: id, input: queryInput }),
      );
    }
  }
}
