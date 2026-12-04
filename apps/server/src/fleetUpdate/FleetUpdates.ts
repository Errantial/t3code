import * as Layer from "effect/Layer";
import {
  type ExecutionEnvironmentDescriptor,
  FleetUpdateError,
  type FleetMachineStatus,
  type FleetRelease,
  type FleetStatusResult,
  type FleetUpdateResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";

const FLEET_RELEASE_REPOSITORY = "Errantial/t3onsteroids";
const GITHUB_API = "https://api.github.com";

const GithubRelease = Schema.Struct({
  tag_name: Schema.String,
  published_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  html_url: Schema.optionalKey(Schema.String),
  assets: Schema.Array(Schema.Struct({ name: Schema.String })),
});
const decodeGithubRelease = Schema.decodeUnknownEffect(Schema.fromJsonString(GithubRelease));

/** The full fork version is encoded in the platform asset names. */
function releaseVersionFromAssets(names: ReadonlyArray<string>): string | null {
  const versions = new Set<string>();
  for (const name of names) {
    const match =
      /^T3-Code-(.+)-x64\.exe$/.exec(name) ??
      /^t3-(.+)-linux-arm64\.tar\.gz$/.exec(name) ??
      /^t3-(.+)-linux-x64\.tar\.gz$/.exec(name);
    if (match?.[1] !== undefined && match[1].length > 0) versions.add(match[1]);
  }
  return versions.size === 1 ? [...versions][0]! : null;
}

function fleetMachineStatus(descriptor: ExecutionEnvironmentDescriptor): FleetMachineStatus {
  const platform = descriptor.platform;
  const variant =
    platform.os === "windows" && descriptor.capabilities.serverSelfUpdate === "desktop-managed"
      ? ("windows-desktop" as const)
      : platform.os === "linux" && descriptor.capabilities.serverSelfUpdate === "boot-service"
        ? ("linux-service" as const)
        : ("manual" as const);
  return {
    environmentId: descriptor.environmentId,
    label: descriptor.label,
    platform: `${platform.os}-${platform.arch}`,
    variant,
    currentVersion: descriptor.serverVersion,
    updateSupported: false,
    reason:
      "This rebuild can inspect fleet releases but does not install them; the Fleet Supervisor deploys.",
  };
}

export class FleetUpdates extends Context.Service<
  FleetUpdates,
  {
    readonly status: (input?: {
      readonly tag?: string | undefined;
    }) => Effect.Effect<FleetStatusResult>;
    readonly update: (input: {
      readonly tag?: string | undefined;
      readonly dryRun?: boolean | undefined;
      readonly confirm?: boolean | undefined;
    }) => Effect.Effect<FleetUpdateResult, FleetUpdateError>;
  }
>()("t3/fleetUpdate/FleetUpdates") {}

const fetchRelease = Effect.fn("FleetUpdates.fetchRelease")(function* (
  httpClient: HttpClient.HttpClient,
  tag: string | undefined,
) {
  const url =
    tag === undefined
      ? `${GITHUB_API}/repos/${FLEET_RELEASE_REPOSITORY}/releases/latest`
      : `${GITHUB_API}/repos/${FLEET_RELEASE_REPOSITORY}/releases/tags/${encodeURIComponent(tag)}`;
  const response = yield* httpClient
    .execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
        HttpClientRequest.setHeader("user-agent", "t3-fleet-update"),
      ),
    )
    .pipe(
      Effect.timeout(Duration.seconds(20)),
      Effect.mapError(
        () =>
          new FleetUpdateError({
            reason: "release_unavailable",
            message: `Could not ask GitHub for ${FLEET_RELEASE_REPOSITORY} releases.`,
          }),
      ),
    );
  if (response.status === 404) {
    return yield* new FleetUpdateError({
      reason: "release_unavailable",
      message: `${FLEET_RELEASE_REPOSITORY} has no release tagged ${tag ?? "latest"}.`,
    });
  }
  const body = yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap((ok) => ok.text),
    Effect.mapError(
      () =>
        new FleetUpdateError({
          reason: "release_unavailable",
          message: `GitHub answered HTTP ${response.status} for ${FLEET_RELEASE_REPOSITORY}.`,
        }),
    ),
  );
  const release = yield* decodeGithubRelease(body).pipe(
    Effect.mapError(
      () =>
        new FleetUpdateError({
          reason: "release_unavailable",
          message: `GitHub returned an unexpected release shape for ${FLEET_RELEASE_REPOSITORY}.`,
        }),
    ),
  );
  const version = releaseVersionFromAssets(release.assets.map((asset) => asset.name));
  if (version === null) {
    return yield* new FleetUpdateError({
      reason: "release_unavailable",
      message: `Release ${release.tag_name} has no platform assets with one full version.`,
    });
  }
  return {
    tag: release.tag_name,
    version,
    ...(release.published_at == null ? {} : { publishedAt: release.published_at }),
    ...(release.html_url === undefined ? {} : { url: release.html_url }),
  } satisfies FleetRelease;
});

const makeService = Effect.fn("FleetUpdates.makeService")(function* () {
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const httpClient = yield* HttpClient.HttpClient;
  const selfUpdate = yield* Effect.serviceOption(ServerSelfUpdate.ServerSelfUpdate);

  const status = Effect.fn("FleetUpdates.status")(function* (input?: {
    readonly tag?: string | undefined;
  }) {
    const machine =
      environment._tag === "Some"
        ? fleetMachineStatus(yield* environment.value.getDescriptor)
        : {
            environmentId: "unknown" as never,
            label: "This machine",
            platform: "unknown",
            variant: "manual" as const,
            currentVersion: "unknown",
            updateSupported: false,
            reason: "Environment information is unavailable.",
          };
    const release = yield* fetchRelease(httpClient, input?.tag).pipe(Effect.result);
    return release._tag === "Failure"
      ? { release: null, machine, releaseError: release.failure.message }
      : { release: release.success, machine };
  });

  const update = Effect.fn("FleetUpdates.update")(function* (input: {
    readonly tag?: string | undefined;
    readonly dryRun?: boolean | undefined;
    readonly confirm?: boolean | undefined;
  }) {
    const dryRun = input.dryRun ?? true;
    const current = yield* status({ tag: input.tag });
    if (current.release === null) {
      return yield* new FleetUpdateError({
        reason: "release_unavailable",
        message: current.releaseError ?? "The fleet release could not be resolved.",
      });
    }
    const release = current.release;
    const machine = current.machine;
    const result = (action: FleetUpdateResult["action"], reason?: string): FleetUpdateResult => ({
      release,
      dryRun,
      machine,
      action,
      fromVersion: machine.currentVersion,
      toVersion: release.version,
      ...(reason === undefined ? {} : { reason }),
    });
    if (dryRun) return result("planned");
    if (input.confirm !== true) {
      return yield* new FleetUpdateError({
        reason: "confirmation_required",
        message: "A fleet update changes machines. Pass confirm:true after the user confirms.",
      });
    }
    if (selfUpdate._tag === "None") {
      return result("unsupported", "The self-update service is unavailable on this machine.");
    }
    const updated = yield* selfUpdate.value
      .update({ targetVersion: release.version })
      .pipe(Effect.result);
    return updated._tag === "Failure"
      ? result("failed", updated.failure.message)
      : updated.success.targetVersion === release.version
        ? result("accepted")
        : result(
            "failed",
            `The machine offered ${updated.success.targetVersion}, not ${release.version}.`,
          );
  });

  return FleetUpdates.of({ status, update });
});

export const layer = Layer.effect(FleetUpdates, makeService());
