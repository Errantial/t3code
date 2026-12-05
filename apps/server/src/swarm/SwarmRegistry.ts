// @effect-diagnostics nodeBuiltinImport:off effectFnOpportunity:off -- imports legacy JSON records during startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ThreadId,
  type OrchestratorMcpCreateSwarmInput,
  type OrchestratorMcpCreateSwarmResult,
} from "@t3tools/contracts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

import * as ServerConfig from "../config.ts";

export interface SwarmMemberRecord {
  readonly key: string;
  readonly title: string;
  readonly task: string;
  readonly taskId: string | null;
  readonly childThreadId: string | null;
  readonly status: string;
  readonly providerInstanceId: string;
  readonly model: string | null;
  readonly isolation?: "shared" | "worktree";
  readonly target?: unknown;
  /** Automatic retries consumed so far; absent on records written before retries. */
  readonly attempt?: number;
  readonly priorTurns?: number;
  readonly replacementCount?: number;
  readonly maxAttempts?: number;
  /** When a scheduled retry becomes due; null while not waiting. */
  readonly retryAfter?: string | null;
  readonly lastError?: string | null;
  /** False after a user stops the member, so the supervisor leaves it alone. */
  readonly autoRetry?: boolean;
}

export interface SwarmRecord {
  readonly id: string;
  readonly architectThreadId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly maxTurns: number | null;
  readonly requestKey?: string;
  readonly creationInput?: OrchestratorMcpCreateSwarmInput;
  readonly creationCancelled?: boolean;
  readonly creationResult?: OrchestratorMcpCreateSwarmResult;
  readonly members: ReadonlyArray<SwarmMemberRecord>;
}

export class SwarmRegistry extends Context.Service<
  SwarmRegistry,
  {
    readonly serialize: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly create: (input: Omit<SwarmRecord, "id" | "createdAt">) => Effect.Effect<SwarmRecord>;
    readonly listForThread: (threadId: string) => Effect.Effect<ReadonlyArray<SwarmRecord>>;
    readonly listAll: () => Effect.Effect<ReadonlyArray<SwarmRecord>>;
    readonly get: (id: string) => Effect.Effect<SwarmRecord | undefined>;
    readonly replace: (record: SwarmRecord) => Effect.Effect<SwarmRecord | undefined>;
    readonly replaceMember: (
      id: string,
      key: string,
      member: SwarmMemberRecord,
    ) => Effect.Effect<SwarmRecord | undefined>;
  }
>()("t3/swarm/SwarmRegistry") {}

const readLegacy = (path: string): ReadonlyArray<SwarmRecord> => {
  const legacy = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
    readonly swarms?: ReadonlyArray<SwarmRecord>;
  };
  if (!Array.isArray(legacy.swarms)) throw new Error(`Invalid swarm registry at ${path}.`);
  return legacy.swarms;
};
const encode = (record: SwarmRecord) => JSON.stringify(record);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;
  const file = NodePath.join(config.stateDir, "swarms.json");
  const decode = (row: { readonly record_json: string }): SwarmRecord =>
    JSON.parse(row.record_json) as SwarmRecord;

  const insert = (record: SwarmRecord) =>
    sql`INSERT OR IGNORE INTO fork_swarms (id, architect_thread_id, record_json)
        VALUES (${record.id}, ${record.architectThreadId}, ${encode(record)})`;

  if (NodeFS.existsSync(file)) {
    const legacy = yield* Effect.sync(() => readLegacy(file));
    yield* sql.withTransaction(Effect.forEach(legacy, insert, { discard: true }));
  }

  const get = Effect.fn("SwarmRegistry.get")(function* (id: string) {
    const rows = yield* sql<{
      readonly record_json: string;
    }>`SELECT record_json FROM fork_swarms WHERE id = ${id}`.pipe(Effect.orDie);
    return rows[0] === undefined ? undefined : decode(rows[0]);
  });

  const replace = Effect.fn("SwarmRegistry.replace")(function* (record: SwarmRecord) {
    const rows = yield* sql<{
      readonly record_json: string;
    }>`UPDATE fork_swarms SET record_json = ${encode(record)} WHERE id = ${record.id}
       RETURNING record_json`.pipe(Effect.orDie);
    return rows[0] === undefined ? undefined : decode(rows[0]);
  });

  return SwarmRegistry.of({
    serialize: lock.withPermit,
    create: Effect.fn("SwarmRegistry.create")(function* (input) {
      const record: SwarmRecord = {
        ...input,
        id: `swarm_${yield* random.uuidV4()}`,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* insert(record).pipe(Effect.orDie);
      return record;
    }),
    listForThread: (threadId) =>
      sql<{
        readonly record_json: string;
      }>`SELECT record_json FROM fork_swarms WHERE architect_thread_id = ${threadId} ORDER BY rowid`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.map(decode)),
      ),
    listAll: () =>
      sql<{
        readonly record_json: string;
      }>`SELECT record_json FROM fork_swarms ORDER BY rowid`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.map(decode)),
      ),
    get,
    replace,
    replaceMember: Effect.fn("SwarmRegistry.replaceMember")(function* (id, key, member) {
      const record = yield* get(id);
      if (record === undefined) return;
      return yield* replace({
        ...record,
        members: record.members.map((candidate) => (candidate.key === key ? member : candidate)),
      });
    }),
  });
}).pipe(Effect.orDie);

export const layer = Layer.effect(SwarmRegistry, make);

export const serializeIfAvailable = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.serviceOption(SwarmRegistry).pipe(
    Effect.flatMap((registry) =>
      registry._tag === "Some" ? registry.value.serialize(effect) : effect,
    ),
  );

export const memberTurnsUsed = Effect.fn("SwarmRegistry.memberTurnsUsed")(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  member: SwarmMemberRecord,
) {
  const priorTurns = member.priorTurns ?? 0;
  if (member.childThreadId === null) return priorTurns;
  const { runs } = yield* threads.getThreadRecords(ThreadId.make(member.childThreadId), ["runs"]);
  return priorTurns + runs.length;
});
