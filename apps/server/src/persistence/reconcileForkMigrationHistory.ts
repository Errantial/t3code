import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import ThreadMessageSearch from "./Migrations/069_ThreadMessageSearch.ts";
import PeerLinks from "./Migrations/070_PeerLinks.ts";
import PeerLinkFence from "./Migrations/071_PeerLinkFence.ts";
import WaitingLinkRequestIndex from "./Migrations/072_WaitingLinkRequestIndex.ts";

type RecordedMigration = { readonly id: number; readonly name: string };

// Fork builds (v1.2.0 through v1.2.2) recorded their own migrations at ids
// main now uses for other schemas. Their migrations were idempotent, so drop
// the records and let main's migrations run.
const FORK_ROWS: ReadonlyArray<RecordedMigration> = [
  { id: 69, name: "ChatGptBrowserProviderOperations" },
  { id: 73, name: "ChatGptBrowserProviderOperations" },
  { id: 75, name: "ProjectionProjectsEnvironmentRoots" },
  { id: 90, name: "ChatGptBrowserProviderOperations" },
  { id: 91, name: "ProjectionProjectsEnvironmentRoots" },
];

const isForkRow = (row: RecordedMigration) =>
  FORK_ROWS.some((fork) => fork.id === row.id && fork.name === row.name);

/**
 * v1.2.0 recorded the browser migration at 69; v1.2.1 and v1.2.2 moved it to
 * 90 and environment roots to 91. Main now owns all three ids. Clear the fork
 * records before the migrator's history check, and run main's 69-72 for a
 * v1.2.0 database that only had the legacy row.
 */
export const reconcileForkMigrationHistory = Effect.fn("reconcileForkMigrationHistory")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const tables = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
        `;
        if (tables.length === 0) return;
        const recorded = (yield* sql<{ readonly migration_id: number; readonly name: string }>`
            SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 69
          `).map((row) => ({ id: row.migration_id, name: row.name }));
        const hadLegacyForkRow = recorded.some(
          (row) => row.id === 69 && row.name === "ChatGptBrowserProviderOperations",
        );
        const forkRows = recorded.filter(isForkRow);
        if (forkRows.length === 0) return;
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE (migration_id = 69 AND name = 'ChatGptBrowserProviderOperations')
             OR (migration_id = 73 AND name = 'ChatGptBrowserProviderOperations')
             OR (migration_id = 75 AND name = 'ProjectionProjectsEnvironmentRoots')
             OR (migration_id = 90 AND name = 'ChatGptBrowserProviderOperations')
             OR (migration_id = 91 AND name = 'ProjectionProjectsEnvironmentRoots')
        `;
        if (!hadLegacyForkRow) return;
        yield* ThreadMessageSearch;
        yield* PeerLinks;
        yield* PeerLinkFence;
        yield* WaitingLinkRequestIndex;
        yield* sql`
          INSERT OR IGNORE INTO effect_sql_migrations (migration_id, name) VALUES
            (69, 'ThreadMessageSearch'),
            (70, 'PeerLinks'),
            (71, 'PeerLinkFence'),
            (72, 'WaitingLinkRequestIndex')
        `;
      }),
    );
  },
);
