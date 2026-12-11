import type {
  CliproxyRoute,
  CliproxyAccount,
  CliproxyCounts,
  CliproxyUsageInput,
  CliproxyUsageResult,
} from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import {
  cliproxyCatalog,
  cliproxyFingerprint,
  parseCliproxyQueue,
} from "./cliproxyUsageRecords.ts";

const DAY_MS = 86_400_000;
const RETENTION_MS = 91 * DAY_MS;
const POLL_MS = 10_000;
const STALE_MS = 45_000;
const BATCH_SIZE = 250;
const MAX_BATCHES_PER_POLL = 8;

type Issue = NonNullable<CliproxyUsageResult["issue"]>;
const unavailable = (issue: Issue): CliproxyUsageResult => ({
  status: "unavailable",
  issue,
  checkedAt: null,
  earliestSample: null,
  incomplete: false,
  accounts: [],
});

export class CliproxyUsageService extends Context.Service<
  CliproxyUsageService,
  {
    readonly read: (input: CliproxyUsageInput) => Effect.Effect<CliproxyUsageResult>;
  }
>()("t3/usage/CliproxyUsageService") {}

const readConfiguration = Effect.gen(function* () {
  const get = (name: string) => Config.String(name).pipe(Config.withDefault(""));
  const enabled = yield* get("T3CODE_CLIPROXY_USAGE_ENABLED");
  if (!enabled || enabled === "false") return yield* Effect.fail("unconfigured" as const);
  const base = (yield* get("T3CODE_CLIPROXY_USAGE_BASE_URL")) || "http://127.0.0.1:8317";
  const file = yield* get("T3CODE_CLIPROXY_USAGE_KEY_FILE");
  const path = yield* Path.Path;
  const url = URL.parse(base);
  if (
    enabled !== "true" ||
    !path.isAbsolute(file) ||
    !url ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    return yield* Effect.fail("invalid-config" as const);
  }
  return { url, file };
}).pipe(Effect.mapError((issue): Issue => (issue === "unconfigured" ? issue : "invalid-config")));

function bounds(input: CliproxyUsageInput) {
  if (input.sinceTime !== undefined || input.untilTime !== undefined) {
    return [Date.parse(input.sinceTime ?? ""), Date.parse(input.untilTime ?? "")] as const;
  }
  const midnight = (day: string, offset: number) => {
    const utc = Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS;
    const options = { timeZone: input.timeZone, adjustForTimeZone: true } as const;
    return Option.match(DateTime.makeZoned(utc, options), {
      onNone: () => utc,
      onSome: DateTime.toEpochMillis,
    });
  };
  return [midnight(input.sinceDay, 0), midnight(input.untilDay, 1)] as const;
}

const decodeEnabled = Schema.decodeUnknownOption(
  Schema.Struct({ "usage-statistics-enabled": Schema.Boolean }),
);
const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const config = yield* Effect.result(readConfiguration);
  if (config._tag === "Failure") {
    return CliproxyUsageService.of({
      read: Effect.fn("CliproxyUsage.read")(function* () {
        return yield* Effect.succeed(unavailable(config.failure));
      }),
    });
  }
  const { url, file } = config.success;
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;
  const sql = yield* SqlClient.SqlClient;
  const proxy = cliproxyFingerprint("proxy-origin", url.origin);
  const state = yield* Ref.make<{
    checkedAt: number | null;
    issue: Issue | null;
    incomplete: boolean;
    active: readonly CliproxyAccount[];
  }>({ checkedAt: null, issue: "starting", incomplete: false, active: [] });
  let nextPrune = 0;

  const get = Effect.fn("CliproxyUsage.managementGet")(
    function* (endpoint: string, key: string) {
      const request = HttpClientRequest.get(new URL(`/v0/management/${endpoint}`, url)).pipe(
        HttpClientRequest.setHeader("Authorization", `Bearer ${key}`),
      );
      const response = yield* http
        .execute(request)
        .pipe(Effect.mapError(() => "unreachable" as const));
      if (response.status === 401 || response.status === 403)
        return yield* Effect.fail("unauthorized" as const);
      if (response.status === 404 || response.status === 405)
        return yield* Effect.fail("unsupported" as const);
      if (response.status !== 200) return yield* Effect.fail("unreachable" as const);
      const body = yield* response.stream.pipe(
        Stream.mapError(() => "invalid-data" as const),
        Stream.limitBytes("16 MiB", () => Stream.fail("invalid-data" as const)),
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (body, chunk) => body + chunk,
        ),
      );
      return yield* decodeBody(body).pipe(Effect.mapError(() => "invalid-data" as const));
    },
    (effect) =>
      effect.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeoutOrElse({
          duration: "3 seconds",
          orElse: () => Effect.fail("unreachable" as const),
        }),
      ),
  );

  const save = Effect.fn("CliproxyUsage.save")(
    function* (batch: NonNullable<ReturnType<typeof parseCliproxyQueue>>, now: number) {
      const accounts = new Map<string, CliproxyAccount>();
      const rows = batch.samples.flatMap(({ timestamp, account, model, counts }) => {
        if (timestamp < now - RETENTION_MS || timestamp > now + DAY_MS) return [];
        accounts.set(`${account.id}:${account.route}`, account);
        return [
          { proxy, timestamp, account_id: account.id, route: account.route, model, ...counts },
        ];
      });
      if (!Arr.isArrayNonEmpty(rows)) return batch.samples.length > 0;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const metadata = [...accounts.values()].map(
            ({ id, route, fingerprint, label, keyNumber, keySuffix }) => ({
              proxy,
              id,
              route,
              fingerprint,
              label,
              key_number: keyNumber,
              key_suffix: keySuffix,
            }),
          );
          if (Arr.isArrayNonEmpty(metadata)) {
            yield* sql`INSERT INTO cliproxy_usage_accounts ${sql.insert(metadata)}
          ON CONFLICT (proxy, id, route) DO UPDATE SET fingerprint = excluded.fingerprint,
          label = excluded.label, key_number = excluded.key_number, key_suffix = excluded.key_suffix`;
          }
          yield* sql`INSERT INTO cliproxy_usage_samples ${sql.insert(rows)}`;
        }),
      );
      return rows.length !== batch.samples.length;
    },
    Effect.mapError(() => "storage" as const),
  );

  const collect = Effect.fn("CliproxyUsage.collect")(
    function* () {
      const key = (yield* fs
        .readFileString(file)
        .pipe(Effect.mapError(() => "invalid-config" as const))).trim();
      if (!key || !/^[\x21-\x7e]{1,1024}$/.test(key))
        return yield* Effect.fail("invalid-config" as const);
      const enabled = decodeEnabled(yield* get("usage-statistics-enabled", key));
      if (Option.isNone(enabled)) return yield* Effect.fail("invalid-data" as const);
      if (!enabled.value["usage-statistics-enabled"])
        return yield* Effect.fail("disabled" as const);
      const [compat, auth] = yield* Effect.all(
        [
          get("openai-compatibility", key).pipe(Effect.orElseSucceed(() => null)),
          get("auth-files", key).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: 2 },
      );
      const catalog = cliproxyCatalog(compat, auth, key);
      const now = yield* Clock.currentTimeMillis;
      let incomplete = catalog.incomplete;
      const active = [...catalog.accounts.values()].filter((account) => account !== null);
      for (let i = 0; i < MAX_BATCHES_PER_POLL; i += 1) {
        const batch = parseCliproxyQueue(
          yield* get(`usage-queue?count=${BATCH_SIZE}`, key),
          catalog,
        );
        if (batch === null) return yield* Effect.fail("invalid-data" as const);
        const dropped = yield* save(batch, now);
        incomplete ||= batch.incomplete || dropped;
        if (batch.full < BATCH_SIZE) break;
        if (i === MAX_BATCHES_PER_POLL - 1) incomplete = true;
      }
      if (now >= nextPrune) {
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`DELETE FROM cliproxy_usage_samples WHERE timestamp < ${now - RETENTION_MS}`;
              yield* sql`DELETE FROM cliproxy_usage_accounts WHERE NOT EXISTS (
        SELECT 1 FROM cliproxy_usage_samples AS sample
        WHERE sample.proxy = cliproxy_usage_accounts.proxy AND sample.account_id = cliproxy_usage_accounts.id
          AND sample.route = cliproxy_usage_accounts.route
      )`;
            }),
          )
          .pipe(Effect.mapError(() => "storage" as const));
        nextPrune = now + DAY_MS;
      }
      const checkedAt = yield* Clock.currentTimeMillis;
      yield* Ref.update(state, (previous) => ({
        checkedAt,
        issue: null,
        active,
        incomplete:
          incomplete ||
          previous.incomplete ||
          (previous.issue !== null && previous.issue !== "starting"),
      }));
    },
    (effect) =>
      effect.pipe(
        Effect.catch((issue) =>
          Ref.update(state, (previous) => ({
            ...previous,
            issue,
            incomplete: true,
          })),
        ),
      ),
  );

  const read = Effect.fn("CliproxyUsage.read")(function* (
    input: CliproxyUsageInput,
  ): Effect.fn.Return<CliproxyUsageResult> {
    const [since, until] = bounds(input);
    if (
      !Number.isFinite(since) ||
      !Number.isFinite(until) ||
      until <= since ||
      until - since > RETENTION_MS + DAY_MS
    ) {
      return unavailable("invalid-data");
    }
    const { active, issue, checkedAt, incomplete } = yield* Ref.get(state);
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.gen(function* () {
      const [earliest] = yield* sql<{
        timestamp: number;
      }>`SELECT timestamp FROM cliproxy_usage_samples
        WHERE proxy = ${proxy} AND timestamp >= ${now - RETENTION_MS} ORDER BY timestamp LIMIT 1`;
      const rows = yield* sql<
        CliproxyCounts & {
          id: string;
          route: CliproxyRoute;
          model: string;
          last_used: number;
          fingerprint: string | null;
          label: string | null;
          key_number: number | null;
          key_suffix: string | null;
        }
      >`SELECT a.id, a.route, sample.model, max(sample.timestamp) AS last_used,
        a.fingerprint, a.label, a.key_number, a.key_suffix,
        sum(sample.success) AS success, sum(sample.failed) AS failed, sum(sample.input) AS input,
        sum(sample.output) AS output, sum(sample.cached) AS cached, sum(sample.reasoning) AS reasoning
        FROM cliproxy_usage_samples AS sample JOIN cliproxy_usage_accounts AS a
          ON a.proxy = sample.proxy AND a.id = sample.account_id AND a.route = sample.route
        WHERE sample.proxy = ${proxy} AND sample.timestamp >= ${Math.max(since, now - RETENTION_MS)} AND sample.timestamp < ${until}
        GROUP BY a.id, a.route, sample.model`;
      const live = issue === null && checkedAt !== null && now - checkedAt <= STALE_MS;
      const accounts = new Map(
        active.map((account) => [
          `${account.id}:${account.route}`,
          {
            ...account,
            quota: live ? account.quota : null,
            models: [] as CliproxyUsageResult["accounts"][number]["models"][number][],
          },
        ]),
      );
      for (const row of rows) {
        const key = `${row.id}:${row.route}`;
        const account = accounts.get(key) ?? {
          id: row.id,
          route: row.route,
          label: row.label,
          fingerprint: row.fingerprint,
          keyNumber: row.key_number,
          keySuffix: row.key_suffix,
          quota: null,
          models: [],
        };
        const { success, failed, input, output, cached, reasoning } = row;
        account.models.push({
          model: row.model,
          lastUsed: row.last_used,
          counts: { success, failed, input, output, cached, reasoning },
        });
        accounts.set(key, account);
      }
      return {
        status: live ? "available" : earliest || active.length > 0 ? "stale" : "unavailable",
        issue: live ? null : (issue ?? "unreachable"),
        checkedAt,
        earliestSample: earliest?.timestamp ?? null,
        incomplete: incomplete || !live || !earliest || since < earliest.timestamp,
        accounts: [...accounts.values()],
      } satisfies CliproxyUsageResult;
    }).pipe(Effect.orElseSucceed(() => unavailable("storage")));
  });

  yield* collect().pipe(Effect.repeat(Schedule.spaced(POLL_MS)), Effect.forkScoped);
  return CliproxyUsageService.of({ read });
});

export const layer = Layer.effect(CliproxyUsageService, make);
