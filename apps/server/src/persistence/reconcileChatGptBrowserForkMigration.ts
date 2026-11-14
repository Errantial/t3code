import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import ThreadMessageSearch from "./Migrations/069_ThreadMessageSearch.ts";
import PeerLinks from "./Migrations/070_PeerLinks.ts";
import PeerLinkFence from "./Migrations/071_PeerLinkFence.ts";
import WaitingLinkRequestIndex from "./Migrations/072_WaitingLinkRequestIndex.ts";

type RecordedMigration = { readonly id: number; readonly name: string };

const MAIN_69_TO_72 = [
  [69, "ThreadMessageSearch"],
  [70, "PeerLinks"],
  [71, "PeerLinkFence"],
  [72, "WaitingLinkRequestIndex"],
] as const;

// Ids fork builds (v1.2.0, v1.2.1) recorded after main's 72. Main has since used
// them, so these records move to the fork's trailing ids (90, 91).
const FORK_IDS_AFTER_72: ReadonlyArray<RecordedMigration> = [
  { id: 73, name: "ChatGptBrowserProviderOperations" },
  { id: 75, name: "ProjectionProjectsEnvironmentRoots" },
];

const isLegacyForkRow = (row: RecordedMigration) =>
  row.id === 69 && row.name === "ChatGptBrowserProviderOperations";

const isForkRowAfter72 = (row: RecordedMigration) =>
  FORK_IDS_AFTER_72.some((fork) => fork.id === row.id && fork.name === row.name);

type ForkHistory = "legacy" | "after72" | "none";

function classifyForkHistory(recorded: ReadonlyArray<RecordedMigration>): ForkHistory | "bad" {
  const later = recorded.filter((row) => row.id >= 69);
  if (later.some(isLegacyForkRow)) {
    return later.length === 1 ? "legacy" : "bad";
  }
  const after72 = recorded.filter((row) => row.id >= 73);
  return after72.length > 0 && after72.every(isForkRowAfter72) ? "after72" : "none";
}

/** The history startup sees once fork ids are reconciled, for read-only preflight checks. */
export function reconciledChatGptBrowserForkHistory(
  recorded: ReadonlyArray<RecordedMigration>,
): ReadonlyArray<RecordedMigration> {
  switch (classifyForkHistory(recorded)) {
    case "legacy":
      return [
        ...recorded.filter((row) => !isLegacyForkRow(row)),
        ...MAIN_69_TO_72.map(([id, name]) => ({ id, name })),
      ];
    case "after72":
      return recorded.filter((row) => !isForkRowAfter72(row));
    default:
      return recorded;
  }
}

// The fork's migrations were recorded as 69, 73 and 75, ids main now uses. They run as 90
// and 91 and are idempotent, so clear the old fork records before the migrator's history
// check; main's ids then run normally.
export const reconcileChatGptBrowserForkMigration = Effect.fn(
  "reconcileChatGptBrowserForkMigration",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return [];
      const history = (yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 69
      `).map((row) => ({ id: row.migration_id, name: row.name }));
      const kind = classifyForkHistory(history);
      if (kind === "bad") {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message:
            "Cannot upgrade a ChatGPT Browser fork database that recorded migrations after its provider-operations migration.",
        });
      }
      if (kind === "after72") {
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE (migration_id = 73 AND name = 'ChatGptBrowserProviderOperations')
             OR (migration_id = 75 AND name = 'ProjectionProjectsEnvironmentRoots')
        `;
        return [];
      }
      if (kind === "none") return [];
      yield* ThreadMessageSearch;
      yield* PeerLinks;
      yield* PeerLinkFence;
      yield* WaitingLinkRequestIndex;
      yield* sql`
        DELETE FROM effect_sql_migrations
        WHERE migration_id = 69 AND name = 'ChatGptBrowserProviderOperations'
      `;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (69, 'ThreadMessageSearch'),
          (70, 'PeerLinks'),
          (71, 'PeerLinkFence'),
          (72, 'WaitingLinkRequestIndex')
      `;
      return MAIN_69_TO_72;
    }),
  );
});
