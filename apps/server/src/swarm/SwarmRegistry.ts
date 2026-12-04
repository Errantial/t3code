// @effect-diagnostics nodeBuiltinImport:off globalDate:off effectFnOpportunity:off -- a small durable JSON registry beside the database.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
  readonly members: ReadonlyArray<SwarmMemberRecord>;
}

export class SwarmRegistry extends Context.Service<
  SwarmRegistry,
  {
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

interface FileShape {
  readonly version: 1;
  readonly swarms: ReadonlyArray<SwarmRecord>;
}

const empty = (): FileShape => ({ version: 1, swarms: [] });

export const layer = Layer.effect(
  SwarmRegistry,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const file = NodePath.join(config.stateDir, "swarms.json");
    const read = (): FileShape => {
      if (!NodeFS.existsSync(file)) return empty();
      const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Partial<FileShape>;
      if (!Array.isArray(parsed.swarms)) throw new Error(`Invalid swarm registry at ${file}.`);
      return { version: 1, swarms: parsed.swarms };
    };
    const write = (value: FileShape) => {
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      NodeFS.renameSync(temporary, file);
    };
    const update = (change: (current: FileShape) => FileShape) =>
      Effect.sync(() => {
        const next = change(read());
        write(next);
        return next;
      });
    return SwarmRegistry.of({
      create: (input) =>
        update((current) => {
          const record: SwarmRecord = {
            ...input,
            id: `swarm_${Date.now().toString(36)}_${current.swarms.length + 1}`,
            createdAt: new Date().toISOString(),
          };
          return { ...current, swarms: [...current.swarms, record] };
        }).pipe(Effect.map((next) => next.swarms.at(-1)!)),
      listForThread: (threadId) =>
        Effect.sync(() => read().swarms.filter((swarm) => swarm.architectThreadId === threadId)),
      listAll: () => Effect.sync(() => read().swarms),
      get: (id) => Effect.sync(() => read().swarms.find((swarm) => swarm.id === id)),
      replace: (record) =>
        update((current) => ({
          ...current,
          swarms: current.swarms.map((swarm) => (swarm.id === record.id ? record : swarm)),
        })).pipe(Effect.map((next) => next.swarms.find((swarm) => swarm.id === record.id))),
      replaceMember: (id, key, member) =>
        update((current) => ({
          ...current,
          swarms: current.swarms.map((swarm) =>
            swarm.id === id
              ? {
                  ...swarm,
                  members: swarm.members.map((candidate) =>
                    candidate.key === key ? member : candidate,
                  ),
                }
              : swarm,
          ),
        })).pipe(Effect.map((next) => next.swarms.find((swarm) => swarm.id === id))),
    });
  }),
);
