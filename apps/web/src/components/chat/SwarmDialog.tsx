import { NetworkIcon } from "lucide-react";
import { useId, useState } from "react";
import { msg, T, useGT, useMessages } from "gt-react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  buildSwarmBriefPrompt,
  SWARM_AGENT_LIMIT_OPTIONS,
  type SwarmIsolation,
  type SwarmWakePolicy,
} from "./swarmBrief";

/** The command palette and the slash menu both open the same dialog. */
export const OPEN_SWARM_EVENT = "t3:open-swarm";

const WAKE_POLICY_ITEMS: ReadonlyArray<{
  readonly value: SwarmWakePolicy;
  readonly label: string;
}> = [
  { value: "group", label: msg("As each member finishes") },
  { value: "failure", label: msg("Failures now, the rest at the end") },
  { value: "batch", label: msg("In batches") },
];

const AGENT_LIMIT_ITEMS = [
  { value: "auto", label: msg("Let the architect decide") },
  ...SWARM_AGENT_LIMIT_OPTIONS.map((limit) => ({
    value: String(limit),
    label: msg`${limit} agents at most`,
  })),
];

/**
 * Collects a swarm brief and hands the composed architect message back to the
 * composer. The message is inserted, not sent: the user still chooses to send
 * it, and can edit the plan the architect receives.
 */
export function SwarmDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (prompt: string) => void;
  /** Set while the environment's Swarm v2 Labs setting is on; absent keeps the original flow. */
  readonly swarmV2?: { readonly architectFullAccess: boolean };
}) {
  const briefId = useId();
  const [brief, setBrief] = useState("");
  const [agentLimit, setAgentLimit] = useState("auto");
  const [isolation, setIsolation] = useState<SwarmIsolation>("shared");
  const gt = useGT();
  const m = useMessages();
  const wakeItems = WAKE_POLICY_ITEMS.map((item) => ({ ...item, label: m(item.label) }));
  const agentItems = AGENT_LIMIT_ITEMS.map((item) => ({ ...item, label: m(item.label) }));
  const [wakePolicy, setWakePolicy] = useState<SwarmWakePolicy>("group");
  const trimmed = brief.trim();
  const close = () => props.onOpenChange(false);

  const submit = () => {
    if (trimmed.length === 0) return;
    props.onSubmit(
      buildSwarmBriefPrompt({
        brief: trimmed,
        maxAgents: agentLimit === "auto" ? null : Number(agentLimit),
        isolation,
        ...(props.swarmV2 === undefined
          ? {}
          : {
              version: 2 as const,
              wakePolicy,
              architectFullAccess: props.swarmV2.architectFullAccess,
            }),
      }),
    );
    setBrief("");
    setAgentLimit("auto");
    setIsolation("shared");
    setWakePolicy("group");
    close();
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            // The dialog is portaled, but React still bubbles its submit to the
            // composer form this dialog is rendered under.
            event.stopPropagation();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <NetworkIcon aria-hidden className="me-2 inline size-4 text-muted-foreground" />
              <T>Start a swarm</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Describe the outcome. An architect agent designs the roster, picks the provider and
                model for each member, and launches them as child threads you can open and follow
                from the thread&apos;s Agents list.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor={briefId}>
                  <T>What should the swarm accomplish?</T>
                </Label>
                <Textarea
                  id={briefId}
                  size="lg"
                  autoFocus
                  value={brief}
                  placeholder={gt`e.g. Compare three caching approaches, have a reviewer stress-test the winner, and write the migration plan.`}
                  onChange={(event) => setBrief(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      submit();
                    }
                  }}
                />
                <span className="text-muted-foreground text-xs">
                  <T>
                    The brief goes into a new message as an editable prompt. Send it to launch the
                    swarm.
                  </T>
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>
                    <T>Team size</T>
                  </Label>
                  <Select
                    value={agentLimit}
                    onValueChange={(value) => {
                      if (typeof value === "string") setAgentLimit(value);
                    }}
                    items={agentItems}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Swarm team size`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {agentItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>
                    <T>Workspace</T>
                  </Label>
                  <label className="flex h-8 items-center gap-2 text-sm">
                    <Checkbox
                      checked={isolation === "worktree"}
                      onCheckedChange={(checked) => setIsolation(checked ? "worktree" : "shared")}
                    />
                    <span className="min-w-0 truncate">
                      <T>One worktree per agent</T>
                    </span>
                  </label>
                  <span className="text-muted-foreground text-xs">
                    {isolation === "worktree" ? (
                      <T>Each member gets its own prepared checkout.</T>
                    ) : (
                      <T>Members share this thread&apos;s checkout.</T>
                    )}
                  </span>
                </div>
                {props.swarmV2 !== undefined ? (
                  <div className="grid gap-1.5">
                    <Label>
                      <T>Wake policy</T>
                    </Label>
                    <Select
                      value={wakePolicy}
                      onValueChange={(value) => {
                        if (value === "group" || value === "failure" || value === "batch") {
                          setWakePolicy(value);
                        }
                      }}
                      items={wakeItems}
                    >
                      <SelectTrigger size="sm" aria-label={gt`When results wake the architect`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {wakeItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={trimmed.length === 0}>
              <T>Add swarm brief</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
