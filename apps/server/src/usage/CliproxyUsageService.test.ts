import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthDiagnosticsReadScope,
  RpcScopeAuthorization,
  UsageDay,
  WS_METHODS,
  WsServerGetCliproxyUsageRpc,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as TestClock from "effect/testing/TestClock";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CliproxyUsageService from "./CliproxyUsageService.ts";

const input = {
  sinceDay: UsageDay.make("1970-01-01"),
  untilDay: UsageDay.make("1970-01-01"),
  timeZone: "UTC",
};

const fixture = Effect.fn("test.cliproxyUsageFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cliproxy-test-" });
  const keyFile = path.join(directory, "key");
  yield* fs.writeFileString(keyFile, "fixture-management-secret\n");
  const down = yield* Ref.make(false);
  const popped = yield* Ref.make(false);
  const contacted = yield* Deferred.make<void>();
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      expect(url.origin).toBe("http://127.0.0.1:18317");
      expect(request.headers.authorization).toBe("Bearer fixture-management-secret");
      yield* Deferred.succeed(contacted, undefined);
      const respond = (body: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, Response.json(body, { status }));
      if (yield* Ref.get(down)) return respond({}, 503);
      switch (url.pathname) {
        case "/v0/management/usage-statistics-enabled":
          return respond({ "usage-statistics-enabled": true });
        case "/v0/management/openai-compatibility":
          return respond({
            "openai-compatibility": [
              {
                prefix: "go",
                "base-url": "https://example.com/v1",
                "api-key-entries": [
                  { "api-key": "upstream-key-aaaa", "auth-index": "a" },
                  { "api-key": "upstream-key-bbbb", "auth-index": "b" },
                ],
              },
            ],
          });
        case "/v0/management/auth-files":
          return respond({ files: [] });
        case "/v0/management/usage-queue": {
          const used = yield* Ref.getAndSet(popped, true);
          return respond(
            used
              ? []
              : ["a", "b"].map((auth_index) => ({
                  timestamp: "1970-01-01T00:00:00Z",
                  auth_index,
                  provider: "openai-compatibility",
                  alias: "go/kimi-k2",
                  model: "kimi-k2",
                  failed: auth_index === "b",
                  tokens: {
                    input_tokens: 30,
                    output_tokens: 10,
                    cached_tokens: 1,
                    reasoning_tokens: 0,
                  },
                })),
          );
        }
        default:
          return respond({}, 404);
      }
    }),
  );
  const configure = (enabled: boolean) =>
    CliproxyUsageService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, http),
          ConfigProvider.layer(
            ConfigProvider.fromUnknown(
              enabled
                ? {
                    T3CODE_CLIPROXY_USAGE_ENABLED: "true",
                    T3CODE_CLIPROXY_USAGE_KEY_FILE: keyFile,
                    T3CODE_CLIPROXY_USAGE_BASE_URL: "http://127.0.0.1:18317",
                  }
                : {},
            ),
          ),
        ),
      ),
    );
  return { configure, down, contacted };
});

const rpc = RpcGroup.make(WsServerGetCliproxyUsageRpc).middleware(RpcScopeAuthorization);
const dependencies = Layer.mergeAll(NodeServices.layer, Sqlite.layerMemory);

it.effect(
  "serves two Go accounts through the diagnostics RPC, retains stale usage, and filters by time",
  () =>
    Effect.gen(function* () {
      const { configure, down, contacted } = yield* fixture();
      const handlers = rpc
        .toLayer(
          Effect.gen(function* () {
            const usage = yield* CliproxyUsageService.CliproxyUsageService;
            return { [WS_METHODS.serverGetCliproxyUsage]: usage.read };
          }),
        )
        .pipe(Layer.provide(configure(true)));
      const context = yield* Layer.build(
        Layer.merge(handlers, RpcAuthorization.layer([AuthDiagnosticsReadScope])),
      );
      const client = yield* RpcTest.makeClient(rpc).pipe(Effect.provideContext(context));
      yield* Deferred.await(contacted);
      yield* TestClock.adjust("1 second");

      const fresh = yield* client[WS_METHODS.serverGetCliproxyUsage](input);
      expect(fresh).toMatchObject({ status: "available", earliestSample: 0 });
      expect(
        fresh.accounts.map(({ keyNumber, models }) => [keyNumber, models[0]?.counts.failed]).sort(),
      ).toEqual([
        [1, 0],
        [2, 1],
      ]);
      expect(JSON.stringify(fresh)).not.toContain("upstream-key-");
      const later = yield* client[WS_METHODS.serverGetCliproxyUsage]({
        ...input,
        sinceTime: "1970-01-01T00:00:01Z",
        untilTime: "1970-01-01T00:00:02Z",
      });
      expect(later.accounts.every(({ models }) => models.length === 0)).toBe(true);

      yield* Ref.set(down, true);
      yield* TestClock.adjust("50 seconds");
      const stale = yield* client[WS_METHODS.serverGetCliproxyUsage](input);
      expect(stale).toMatchObject({
        status: "stale",
        issue: "unreachable",
        checkedAt: fresh.checkedAt,
      });
      expect(stale.accounts).toEqual(fresh.accounts);
    }).pipe(Effect.provide(dependencies)),
);

it.effect("distinguishes unconfigured and unavailable proxy without returning zero usage", () =>
  Effect.gen(function* () {
    const { configure, down, contacted } = yield* fixture();
    const read = Effect.gen(function* () {
      const usage = yield* CliproxyUsageService.CliproxyUsageService;
      return yield* usage.read(input);
    });
    const unconfigured = yield* read.pipe(Effect.provide(configure(false)));
    expect(unconfigured).toMatchObject({
      status: "unavailable",
      issue: "unconfigured",
      accounts: [],
    });
    expect(yield* Deferred.isDone(contacted)).toBe(false);

    yield* Ref.set(down, true);
    const unavailable = yield* Effect.gen(function* () {
      yield* Deferred.await(contacted);
      yield* TestClock.adjust("1 second");
      return yield* read;
    }).pipe(Effect.provide(configure(true)));
    expect(unavailable).toMatchObject({
      status: "unavailable",
      issue: "unreachable",
      accounts: [],
      earliestSample: null,
    });
  }).pipe(Effect.provide(dependencies)),
);
