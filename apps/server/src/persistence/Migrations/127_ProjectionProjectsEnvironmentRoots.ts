import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A project may name a workspace root per linked environment. This build only
  // stores the map; the target verifies the path and its repository at use time.
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('projection_projects')
    WHERE name = 'environment_roots_json'
  `;
  if (columns.length > 0) return;
  yield* sql`
    ALTER TABLE projection_projects
    ADD COLUMN environment_roots_json TEXT NOT NULL DEFAULT '{}'
  `;
});
