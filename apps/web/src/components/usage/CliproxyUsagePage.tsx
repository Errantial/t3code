import {
  type CliproxyCounts,
  type CliproxyRoute,
  type CliproxyUsageResult,
} from "@t3tools/contracts";
import { formatCount, makeWindow } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { usePrimarySettings } from "../../hooks/useSettings";
import {
  refreshCliproxyUsage,
  useCliproxyUsage,
  type CliproxyEnvironmentUsage,
} from "../../state/cliproxyUsage";
import { resolveHour12 } from "../../timestampFormat";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { ModelBrandIcon } from "../chat/ProviderInstanceIcon";
import { resolveModelBrand } from "../chat/modelBrand";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { mergeCliproxyFleet } from "./cliproxyFleetUsage";
import { WINDOW_OPTIONS } from "./usageShortcuts";

const ROUTE_NAMES = {
  go: "OpenCode Go",
  nano: "NanoGPT",
  rl: "Refuseless",
  ablit: "Abliteration",
  lfm: "Liquid",
  codex: "Codex OAuth",
  claude: "Claude OAuth",
  antigravity: "Antigravity / Gemini",
  other: msg("Other routes"),
} satisfies Record<CliproxyRoute, string>;

const ISSUES = {
  unconfigured: msg("Collection is not configured."),
  "invalid-config": msg("Check this host’s collector settings and key file."),
  starting: msg("Waiting for the first collection."),
  unreachable: msg("The local proxy is unreachable."),
  unauthorized: msg("The proxy rejected the management key."),
  unsupported: msg("This proxy does not expose the supported usage endpoints."),
  disabled: msg("Usage statistics are disabled on the proxy."),
  "invalid-data": msg("The proxy did not return valid usage data."),
  storage: msg("This host could not access its saved usage."),
} satisfies Record<NonNullable<CliproxyUsageResult["issue"]>, string>;

const CONNECTION_STATUS = {
  disconnected: msg("Disconnected"),
  pending: msg("Waiting for this environment"),
  restricted: msg("Diagnostics access is required"),
  failed: msg("This environment could not report CLIProxy usage"),
};

const COUNT_COLUMNS = [
  ["requests", msg("Requests")],
  ["success", msg("Succeeded")],
  ["failed", msg("Failed")],
  ["input", msg("Input tokens")],
  ["output", msg("Output tokens")],
  ["cached", msg("Cached tokens")],
  ["reasoning", msg("Reasoning tokens")],
] as const;

function CountHeadings() {
  const m = useMessages();
  return COUNT_COLUMNS.map(([key, label]) => (
    <TableHead key={key} className="text-right" scope="col">
      {m(label)}
    </TableHead>
  ));
}

function CountCells({ counts }: { readonly counts: CliproxyCounts | null }) {
  const locale = useLocale();
  return COUNT_COLUMNS.map(([key]) => (
    <TableCell key={key} className="text-right">
      <span className="tabular-nums">
        {counts === null
          ? "–"
          : formatCount(key === "requests" ? counts.success + counts.failed : counts[key], locale)}
      </span>
    </TableCell>
  ));
}

function UsageTime({ time, hour12 }: { readonly time: number | null; readonly hour12: boolean }) {
  const locale = useLocale();
  if (time === null) return "–";
  const iso = new Date(time).toISOString();
  const formatted = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12,
  }).format(time);
  return <time dateTime={iso}>{formatted}</time>;
}

export function CliproxyUsageView({
  environments,
  hour12,
}: {
  readonly environments: readonly CliproxyEnvironmentUsage[];
  readonly hour12: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const locale = useLocale();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const { fleet, machines, accounts } = mergeCliproxyFleet(environments);
  const hasData = machines.some(({ result }) => result !== null && result.status !== "unavailable");
  const partial = machines.some(
    ({ result }) => result?.status !== "available" || result.incomplete,
  );

  return (
    <div className="space-y-8 pb-8">
      <section className="space-y-3" aria-label={gt`Fleet totals`}>
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">
            <T>Fleet totals</T>
          </h2>
          <p className="text-xs text-muted-foreground">
            <T>
              Recorded usage in the selected period. Older activity and gaps in collection may be
              missing.
            </T>
          </p>
          {hasData && partial ? (
            <p className="text-xs text-muted-foreground">
              <T>Some environments have incomplete or stale data.</T>
            </p>
          ) : null}
        </div>
        {machines.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>Connect an environment to see CLIProxy usage.</T>
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  <T>Environment</T>
                </TableHead>
                <CountHeadings />
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>
                  <span className="font-semibold">
                    <T>All reporting environments</T>
                  </span>
                </TableCell>
                <CountCells counts={hasData ? fleet : null} />
              </TableRow>
              {machines.map(({ id, label, status, result, counts }) => (
                <TableRow key={id}>
                  <TableCell>
                    <div className="font-medium">{label}</div>
                    <div className="space-y-0.5 text-muted-foreground">
                      {status !== "answered" ? <div>{m(CONNECTION_STATUS[status])}</div> : null}
                      {result?.status === "stale" ? (
                        <div>
                          <T>Stale · showing saved usage</T>
                        </div>
                      ) : null}
                      {result?.issue ? <div>{m(ISSUES[result.issue])}</div> : null}
                      {result?.status === "available" && result.incomplete ? (
                        <div>
                          <T>Collection may have gaps</T>
                        </div>
                      ) : null}
                      {result?.earliestSample != null ? (
                        <div>
                          <T>
                            Recorded since{" "}
                            <Var>
                              <UsageTime time={result.earliestSample} hour12={hour12} />
                            </Var>
                          </T>
                        </div>
                      ) : null}
                      {result?.checkedAt != null ? (
                        <div>
                          <T>
                            Last collected{" "}
                            <Var>
                              <UsageTime time={result.checkedAt} hour12={hour12} />
                            </Var>
                          </T>
                        </div>
                      ) : null}
                    </div>
                  </TableCell>
                  <CountCells counts={result && result.status !== "unavailable" ? counts : null} />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      {accounts.length > 0 ? (
        <section className="space-y-4" aria-label={gt`Upstream accounts`}>
          <h2 className="text-sm font-semibold">
            <T>Upstream accounts</T>
          </h2>
          {(Object.keys(ROUTE_NAMES) as CliproxyRoute[]).map((route) => {
            const rows = accounts
              .filter(({ account }) => account.route === route)
              .sort(
                (a, b) =>
                  (a.account.keyNumber ?? 0) - (b.account.keyNumber ?? 0) ||
                  a.key.localeCompare(b.key),
              );
            if (rows.length === 0) return null;
            const routeLabel = route === "other" ? m(ROUTE_NAMES.other) : ROUTE_NAMES[route];
            return (
              <div key={route} className="space-y-1">
                <h3 className="text-xs font-semibold text-muted-foreground">{routeLabel}</h3>
                <Table aria-label={routeLabel}>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        <T>Account</T>
                      </TableHead>
                      <CountHeadings />
                      <TableHead scope="col">
                        <T>Last used</T>
                      </TableHead>
                      <TableHead scope="col">
                        <T>Quota / balance</T>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.flatMap(({ account, key, counts, models, lastUsed, machines: hosts }) => {
                      const display =
                        account.label ??
                        (account.keyNumber !== null
                          ? gt`Key ${{ number: account.keyNumber }}`
                          : account.id === "unattributed"
                            ? gt`Unattributed requests`
                            : gt`Account ${{ id: account.id.slice(0, 8) }}`);
                      const name =
                        account.keySuffix === null ? display : `${display} · …${account.keySuffix}`;
                      const isExpanded = expanded.has(key);
                      const machineLabels = hosts.map(({ label }) => label).join(", ");
                      const title: ReactNode =
                        models.length === 0 ? (
                          name
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-expanded={isExpanded}
                            onClick={() => {
                              const next = new Set(expanded);
                              if (isExpanded) next.delete(key);
                              else next.add(key);
                              setExpanded(next);
                            }}
                          >
                            <ChevronRightIcon className={isExpanded ? "rotate-90" : undefined} />
                            {name}
                          </Button>
                        );
                      return [
                        <TableRow key={key}>
                          <TableCell>
                            <div className="font-medium">{title}</div>
                            <div className="max-w-56 whitespace-normal text-muted-foreground">
                              {machineLabels}
                            </div>
                          </TableCell>
                          <CountCells counts={counts} />
                          <TableCell>
                            <UsageTime time={lastUsed} hour12={hour12} />
                          </TableCell>
                          <TableCell>
                            {account.quota === null ? (
                              <T>Unknown</T>
                            ) : (
                              <>
                                <T>
                                  <Var>
                                    {new Intl.NumberFormat(locale, {
                                      style: "percent",
                                      maximumFractionDigits: 1,
                                    }).format(account.quota.usedPercent / 100)}
                                  </Var>{" "}
                                  used
                                </T>
                                <div className="text-muted-foreground">
                                  <UsageTime time={account.quota.observedAt} hour12={hour12} />
                                </div>
                              </>
                            )}
                          </TableCell>
                        </TableRow>,
                        ...(isExpanded
                          ? models.map((model) => (
                              <TableRow key={JSON.stringify([key, model.model])}>
                                <TableCell>
                                  <span className="flex items-center gap-2 ps-4">
                                    <ModelBrandIcon
                                      brand={resolveModelBrand({ slug: model.model })}
                                    />
                                    {model.model || gt`Unknown model`}
                                  </span>
                                </TableCell>
                                <CountCells counts={model.counts} />
                                <TableCell>
                                  <UsageTime time={model.lastUsed} hour12={hour12} />
                                </TableCell>
                                <TableCell>{"–"}</TableCell>
                              </TableRow>
                            ))
                          : []),
                      ];
                    })}
                  </TableBody>
                </Table>
              </div>
            );
          })}
        </section>
      ) : hasData ? (
        <p className="text-sm text-muted-foreground">
          <T>No CLIProxy accounts or recorded usage yet.</T>
        </p>
      ) : null}
    </div>
  );
}

export function CliproxyUsagePage({ onBack }: { readonly onBack: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const [window, setWindow] = useState(() => ({ days: 30, input: makeWindow(30) }));
  const environments = useCliproxyUsage(window.input);
  const selectWindow = (days: number) => {
    const input = makeWindow(days, undefined, days === 1 ? "hour" : "day");
    setWindow({ days, input });
    return input;
  };
  return (
    <AppRouteModal label={gt`CLIProxy usage`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 flex-wrap items-center gap-2 border-b ps-4 pe-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <T>Usage</T>
          </Button>
          <ChevronRightIcon className="size-3 text-muted-foreground" aria-hidden />
          <h1 className="text-sm font-semibold">{gt`CLIProxy usage`}</h1>
          <div className="ms-auto flex items-center gap-2">
            <Select
              value={window.days}
              onValueChange={(days) => {
                if (days !== null) selectWindow(days);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Usage period`}>
                <SelectValue>
                  {m(
                    WINDOW_OPTIONS.find(({ days }) => days === window.days)?.label ??
                      WINDOW_OPTIONS[2].label,
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {WINDOW_OPTIONS.map(({ days, label }) => (
                  <SelectItem key={days} value={days}>
                    {m(label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => refreshCliproxyUsage(selectWindow(window.days), environments)}
            >
              <T>Refresh</T>
            </Button>
            <AppRouteModalClose />
          </div>
        </header>
        <ScrollArea className="min-h-0 flex-1" observeContent>
          <WorkspacePageContainer width="expanded">
            <CliproxyUsageView environments={environments} hour12={hour12} />
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}
