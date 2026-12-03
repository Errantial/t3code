import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { deriveTokenThroughput, formatTokensPerSecond } from "~/lib/tokenThroughput";
import { useQuietThreadProjection } from "../../state/entities";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useThreadTokenRatePreference } from "./threadTokenRatePreference";
import { useClientSettings } from "../../hooks/useSettings";

/**
 * Everything the tokens/sec feature needs from a thread ref: the opt-out, and the
 * last finished turn's rate read straight from the thread projection.
 */
function useThreadTokenRate(threadRef: ScopedThreadRef | null | undefined) {
  const globallyEnabled = useClientSettings((s) => s.threadTokenRateEnabled);
  const { enabled: threadEnabled, setEnabled } = useThreadTokenRatePreference(threadRef ?? null);
  const enabled = globallyEnabled && threadEnabled;
  const projection = useQuietThreadProjection(enabled ? (threadRef ?? null) : null)?.projection;
  const providerTurns = projection?.providerTurns;
  const throughput =
    enabled && providerTurns
      ? deriveTokenThroughput(providerTurns, projection?.thread.activeProviderThreadId)
      : null;
  return { enabled, setEnabled, throughput };
}

/** Last finished turn's output rate; renders nothing when off or when the provider reported no complete total. */
export function ThreadTokenRateBadge(props: { threadRef: ScopedThreadRef | undefined }) {
  const { throughput } = useThreadTokenRate(props.threadRef);
  const gt = useGT();
  if (throughput === null) return null;
  const label = formatTokensPerSecond(throughput.tokensPerSecond);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-slot="token-rate-badge"
            aria-label={gt`Last turn averaged ${label}`}
            className="shrink-0 cursor-default px-1 text-muted-foreground text-2xs tabular-nums"
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {gt`${throughput.outputTokens.toLocaleString()} output tokens over ${(
          throughput.elapsedMs / 1000
        ).toFixed(1)}s, including tool time`}
      </TooltipPopup>
    </Tooltip>
  );
}
