// @effect-diagnostics nodeBuiltinImport:off -- choose path rules for the target operating system.
import * as NodePath from "node:path";
import type { Project } from "@t3tools/contracts";

/**
 * Matches a caller's canonical repository key against a target's own projects.
 * The target never trusts a project id from another environment; callers and
 * the peer share this rule so a launch and a delegated task agree.
 */
export type RepositoryMatch =
  | { readonly kind: "one"; readonly project: Project }
  | { readonly kind: "none" }
  | { readonly kind: "many"; readonly candidates: ReadonlyArray<Project> };

export const matchRepositoryKey = (
  projects: ReadonlyArray<Project>,
  repositoryKey: string,
): RepositoryMatch => {
  const matches = projects.filter(
    (project) => project.deletedAt === null && matchesRepositoryPlacement(project, repositoryKey),
  );
  if (matches.length === 1) return { kind: "one", project: matches[0]! };
  if (matches.length === 0) return { kind: "none" };
  return { kind: "many", candidates: matches };
};

const normalizeTargetRoot = (root: string) =>
  /^[A-Za-z]:[\\/]|^\\\\/.test(root)
    ? NodePath.win32.resolve(root).replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
    : NodePath.posix.resolve(root);

export const matchesRepositoryPlacement = (
  project: Pick<Project, "repositoryIdentity" | "workspaceRoot">,
  repositoryKey: string,
  workspaceRoot?: string,
): boolean =>
  project.repositoryIdentity?.canonicalKey === repositoryKey &&
  (workspaceRoot === undefined ||
    normalizeTargetRoot(project.workspaceRoot) === normalizeTargetRoot(workspaceRoot));
