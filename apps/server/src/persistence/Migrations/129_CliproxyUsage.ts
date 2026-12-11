import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE cliproxy_usage_accounts (
    proxy TEXT NOT NULL,
    id TEXT NOT NULL,
    route TEXT NOT NULL,
    fingerprint TEXT,
    label TEXT,
    key_number INTEGER,
    key_suffix TEXT,
    PRIMARY KEY (proxy, id, route)
  )`;
  yield* sql`CREATE TABLE cliproxy_usage_samples (
    proxy TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    account_id TEXT NOT NULL,
    route TEXT NOT NULL,
    model TEXT NOT NULL,
    success INTEGER NOT NULL,
    failed INTEGER NOT NULL,
    input INTEGER NOT NULL,
    output INTEGER NOT NULL,
    cached INTEGER NOT NULL,
    reasoning INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX cliproxy_usage_samples_time ON cliproxy_usage_samples (proxy, timestamp)`;
  yield* sql`CREATE INDEX cliproxy_usage_samples_account ON cliproxy_usage_samples (proxy, account_id, route)`;
  yield* sql`CREATE INDEX cliproxy_usage_samples_expiry ON cliproxy_usage_samples (timestamp)`;
});
