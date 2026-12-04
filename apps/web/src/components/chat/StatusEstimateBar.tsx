import { ChevronDownIcon, EyeOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import type { StatusEstimateState } from "@t3tools/contracts";

import { cn } from "../../lib/utils";

export interface StatusEstimateDisplaySettings {
  readonly showPercent: boolean;
  readonly showStatus: boolean;
  readonly showDetails: boolean;
}

export function StatusEstimateBar({
  state,
  settings,
  onDisable,
}: {
  state: StatusEstimateState;
  settings: StatusEstimateDisplaySettings;
  /** Absent when this connection cannot write server settings. */
  onDisable?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [fadingKey, setFadingKey] = useState<string | null>(null);
  const [removedKey, setRemovedKey] = useState<string | null>(null);
  const done = state.phase === "done";
  const key = `${state.runId ?? ""}:${DateTime.toEpochMillis(state.updatedAt)}`;
  const fading = done && fadingKey === key;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules the done-state fade with the wall clock and clears the timers on unmount
  useEffect(() => {
    if (state.expiresAt === null) return;
    const delay = Math.max(0, DateTime.toEpochMillis(state.expiresAt) - Date.now());
    // Fade during the last second, then unmount when the server's done window ends.
    const fadeTimer = setTimeout(() => setFadingKey(key), Math.max(0, delay - 1_000));
    const removeTimer = setTimeout(() => setRemovedKey(key), delay);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(removeTimer);
    };
  }, [key, state.expiresAt]);

  if (done && removedKey === key) return null;
  const details = state.details?.trim();
  const showDetails = settings.showDetails && details !== undefined && details.length > 0;

  return (
    <div
      data-testid="status-estimate-bar"
      data-phase={state.phase}
      className={cn(
        "rounded-lg border border-border/60 bg-muted/35 px-3 py-1.5 text-xs text-muted-foreground transition-opacity duration-1000 motion-reduce:transition-none",
        fading ? "opacity-0" : done ? "opacity-70" : null,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-3xs font-medium tracking-wide uppercase">
          {gt`Estimate`}
        </span>
        {settings.showPercent ? (
          <>
            <div
              role="progressbar"
              aria-label={gt`Estimated progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(state.percent)}
              className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-border"
            >
              <div
                className={cn("h-full rounded-full", done ? "bg-primary" : "bg-primary/70")}
                style={{ width: `${Math.min(100, Math.max(0, state.percent))}%` }}
              />
            </div>
            <span className="w-8 shrink-0 text-right tabular-nums">
              {Math.round(state.percent)}%
            </span>
          </>
        ) : null}
        {settings.showStatus ? (
          <span className="min-w-0 flex-1 truncate">{state.status}</span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        {showDetails ? (
          <button
            type="button"
            aria-label={expanded ? gt`Hide estimate details` : gt`Show estimate details`}
            aria-expanded={expanded}
            className="shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground"
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform motion-reduce:transition-none",
                expanded ? "rotate-180" : null,
              )}
            />
          </button>
        ) : null}
        {onDisable ? (
          <button
            type="button"
            aria-label={gt`Turn off status estimates`}
            className="shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground"
            onClick={onDisable}
          >
            <EyeOffIcon aria-hidden className="size-3.5" />
          </button>
        ) : null}
      </div>
      {showDetails && expanded ? (
        <p className="mt-1.5 border-t border-border/50 pt-1.5 whitespace-normal">{details}</p>
      ) : null}
    </div>
  );
}
