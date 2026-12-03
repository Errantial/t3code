import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import { useGT, T } from "gt-react";
import { useState } from "react";

import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function RootRow({
  link,
  value,
  disabled,
  onSave,
}: {
  readonly link: PeerLinkSummary;
  readonly value: string;
  readonly disabled: boolean;
  readonly onSave: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const gt = useGT();
  const dirty = draft !== value;
  return (
    <SettingsRow
      title={link.label}
      description={
        link.status === "reachable"
          ? gt`Path to this project's checkout on that machine.`
          : gt`The link is not reachable now; the path is stored but unverified.`
      }
      control={
        <div className="flex items-center gap-2">
          <Input
            className="w-64"
            value={draft}
            disabled={disabled}
            placeholder={gt`D:\\work\\project or /srv/project`}
            onChange={(event) => setDraft(event.currentTarget.value)}
            aria-label={gt`Workspace root on ${link.label}`}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !dirty}
            onClick={() => void onSave(draft.trim())}
          >
            <T>Save</T>
          </Button>
        </div>
      }
    />
  );
}

function CheckoutRoots({ member }: { member: SidebarProjectGroupMember }) {
  const environmentId = member.environmentId;
  const links = useEnvironmentQuery(peerLinkEnvironment.list({ environmentId, input: {} }));
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const gt = useGT();
  const [saving, setSaving] = useState<string | null>(null);
  if (!links.data || links.data.links.length === 0) return null;
  const roots = member.environmentRoots;

  const save = async (targetId: EnvironmentId, value: string) => {
    setSaving(targetId);
    const next: Record<string, string> = { ...roots };
    if (value === "") delete next[targetId];
    else next[targetId] = value;
    const result = await updateProject({
      environmentId,
      input: { projectId: member.id, environmentRoots: next },
    });
    setSaving(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save the environment root`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };

  return (
    <>
      {links.data.links.map((link) => (
        <RootRow
          key={`${member.physicalProjectKey}:${link.environmentId}:${roots?.[link.environmentId] ?? ""}`}
          link={link}
          value={roots?.[link.environmentId] ?? ""}
          disabled={saving !== null}
          onSave={(value) => save(link.environmentId, value)}
        />
      ))}
    </>
  );
}

/** Project settings: the project's checkout path on each linked environment. */
export function ProjectEnvironmentRootsSettings({
  members,
}: {
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  const checkouts = members.filter((member) => !member.isScratch);
  if (checkouts.length === 0) return null;
  return (
    <SettingsSection id="environment-roots" title={gt`Environment roots`}>
      {checkouts.map((member) => (
        <CheckoutRoots key={member.physicalProjectKey} member={member} />
      ))}
    </SettingsSection>
  );
}
