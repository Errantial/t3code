import type { ScopedThreadRef } from "@t3tools/contracts";
import { NetworkIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useThreadProjection } from "../../state/entities";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

/** The app-owned children launched for this thread, shown as the Swarm panel. */
export function ThreadSwarmChip({ threadRef }: { threadRef: ScopedThreadRef | undefined }) {
  const gt = useGT();
  const projection = useThreadProjection(threadRef ?? null)?.projection;
  const members = (projection?.subagents ?? []).filter((member) => member.origin === "app_owned");
  if (members.length === 0) return null;
  const running = members.filter(
    (member) => member.status === "running" || member.status === "pending",
  ).length;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button size="xs" variant="ghost-muted" className="shrink-0">
            <NetworkIcon className="size-3.5" />
            {running > 0 ? gt`${running} running` : gt`${members.length} agents`}
          </Button>
        }
      />
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Swarm`}</DialogTitle>
          <DialogDescription>
            {gt`Child agents this thread launched. Open one to follow its work.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="flex flex-col gap-2">
            {members.map((member) => (
              <li
                key={member.id}
                className="flex items-center justify-between gap-3 rounded-md border p-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">
                    {member.title ?? member.prompt.slice(0, 80)}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {member.model ?? member.driver}
                  </div>
                </div>
                <Badge variant={member.status === "failed" ? "error" : "secondary"}>
                  {member.status}
                </Badge>
              </li>
            ))}
          </ul>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
