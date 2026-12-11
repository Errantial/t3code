// @effect-diagnostics nodeBuiltinImport:off - synchronous hashing in the pure proxy record decoder.
import * as NodeCrypto from "node:crypto";
import { type CliproxyAccount, type CliproxyCounts, type CliproxyRoute } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const tokens = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const decodeRecord = Schema.decodeUnknownOption(
  Schema.Struct({
    timestamp: Schema.String,
    auth_index: Schema.optionalKey(Schema.String),
    provider: Schema.String,
    model: Schema.String,
    alias: Schema.optionalKey(Schema.String),
    api_key: Schema.optionalKey(Schema.String),
    failed: Schema.Boolean,
    tokens: Schema.Struct({
      input_tokens: tokens,
      output_tokens: tokens,
      cached_tokens: tokens,
      cache_read_tokens: Schema.optionalKey(tokens),
      cache_read_tokens_present: Schema.optionalKey(Schema.Boolean),
      reasoning_tokens: tokens,
    }),
  }),
);

const AuthFile = Schema.Struct({
  auth_index: Schema.String,
  provider: Schema.String,
  account_type: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  id_token: Schema.optionalKey(
    Schema.Struct({ chatgpt_account_id: Schema.optionalKey(Schema.String) }),
  ),
  quota: Schema.optionalKey(
    Schema.Struct({
      observed_at: Schema.optionalKey(Schema.String),
      signals: Schema.Record(Schema.String, Schema.String),
    }),
  ),
});
const decodeAuthFile = Schema.decodeUnknownOption(AuthFile);

const decodeCompat = Schema.decodeUnknownOption(
  Schema.Struct({
    prefix: Schema.optionalKey(Schema.String),
    "base-url": Schema.String,
    "api-key-entries": Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          "api-key": Schema.String,
          "auth-index": Schema.optionalKey(Schema.String),
        }),
      ),
    ),
  }),
);

const arrayEnvelope = (field: string) =>
  Schema.decodeUnknownOption(
    Schema.Struct({ [field]: Schema.NullOr(Schema.Array(Schema.Unknown)) }),
  );
const decodeFiles = arrayEnvelope("files");
const decodeCompatibility = arrayEnvelope("openai-compatibility");
const decodeQueue = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

export function cliproxyFingerprint(...parts: readonly string[]) {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

function compatRoute(value: string | undefined): CliproxyRoute {
  switch (value?.trim().toLowerCase()) {
    case "go":
      return "go";
    case "nano":
      return "nano";
    case "rl":
      return "rl";
    case "ablit":
      return "ablit";
    case "lfm":
      return "lfm";
    default:
      return "other";
  }
}

function providerRoute(provider: string): CliproxyRoute {
  switch (provider.trim().toLowerCase()) {
    case "codex":
      return "codex";
    case "claude":
      return "claude";
    case "antigravity":
    case "gemini":
    case "gemini-cli":
      return "antigravity";
    default:
      return "other";
  }
}

function emptyAccount(id: string, route: CliproxyRoute): CliproxyAccount {
  return {
    id,
    route,
    fingerprint: null,
    label: null,
    keyNumber: null,
    keySuffix: null,
    quota: null,
  };
}

function hasSecret(text: string, secrets: ReadonlySet<string>) {
  for (const secret of secrets) {
    if (secret && (text === secret || (secret.length >= 8 && text.includes(secret)))) return true;
  }
  return false;
}

function keySuffix(key: string) {
  return /^[\w-]{12,}$/.test(key) ? key.slice(-4) : null;
}

function apiAccount(
  index: string,
  route: CliproxyRoute,
  key: string,
  base: string,
  keyNumber: number | null,
): CliproxyAccount {
  const keyId = cliproxyFingerprint("upstream-key", base.trim().replace(/\/+$/, ""), key);
  return {
    ...emptyAccount(cliproxyFingerprint("local-key", index, keyId), route),
    fingerprint: base.trim() ? keyId : null,
    keyNumber,
    keySuffix: keySuffix(key),
  };
}

function passiveQuota(file: typeof AuthFile.Type): CliproxyAccount["quota"] {
  const observedAt = Date.parse(file.quota?.observed_at ?? "");
  if (!Number.isFinite(observedAt) || observedAt < 0 || !file.quota) return null;
  for (const [name, value] of Object.entries(file.quota.signals)) {
    const header = name.toLowerCase();
    const codex = file.provider === "codex" && header === "x-codex-primary-used-percent";
    const claude =
      file.provider === "claude" && header === "anthropic-ratelimit-unified-5h-utilization";
    if (!(codex || claude) || !/^\d+(?:\.\d+)?$/.test(value)) continue;
    const usedPercent = Number(value) * (claude ? 100 : 1);
    if (usedPercent <= 100) return { usedPercent, observedAt };
  }
  return null;
}

export function cliproxyCatalog(
  compatibility: unknown,
  credentials: unknown,
  managementKey: string,
) {
  const compat = Option.getOrNull(decodeCompatibility(compatibility));
  const auth = Option.getOrNull(decodeFiles(credentials));
  const files = (auth?.files ?? []).flatMap((raw) => Option.toArray(decodeAuthFile(raw)));
  const entries = (compat?.["openai-compatibility"] ?? []).flatMap((raw) =>
    Option.toArray(decodeCompat(raw)),
  );
  const secrets = new Set([managementKey]);
  const accounts = new Map<string, CliproxyAccount | null>();
  const add = (index: string, account: CliproxyAccount) => {
    if (!accounts.has(index)) accounts.set(index, account);
    else if (accounts.get(index)?.id !== account.id || accounts.get(index)?.route !== account.route)
      accounts.set(index, null);
  };
  for (const entry of entries) {
    for (const [offset, config] of (entry["api-key-entries"] ?? []).entries()) {
      const key = config["api-key"].trim();
      if (!key) continue;
      secrets.add(key);
      const index = config["auth-index"];
      if (index)
        add(
          index,
          apiAccount(index, compatRoute(entry.prefix), key, entry["base-url"], offset + 1),
        );
    }
  }
  for (const file of files) {
    if (file.account_type === "api_key" && file.account) secrets.add(file.account);
  }
  for (const file of files) {
    const index = file.auth_index;
    if (!index || (file.account_type === "api_key" && accounts.has(index))) continue;
    const route = providerRoute(file.provider);
    if (file.account_type === "api_key" && file.account) {
      add(index, apiAccount(index, route, file.account, "", null));
      continue;
    }
    const email = file.account_type === "oauth" ? (file.email ?? file.account) : undefined;
    const label =
      email &&
      email.length <= 254 &&
      /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email) &&
      !hasSecret(email, secrets)
        ? email
        : null;
    const codexWorkspace =
      file.provider === "codex" && label ? file.id_token?.chatgpt_account_id?.trim() : undefined;
    add(index, {
      ...emptyAccount(
        cliproxyFingerprint(
          "local-auth",
          index,
          email ?? "",
          file.id_token?.chatgpt_account_id ?? "",
        ),
        route,
      ),
      fingerprint:
        codexWorkspace && label
          ? cliproxyFingerprint("codex-oauth", codexWorkspace, label.toLowerCase())
          : null,
      label,
      quota: file.account_type === "oauth" ? passiveQuota(file) : null,
    });
  }
  return {
    accounts,
    secrets,
    incomplete:
      compat === null ||
      auth === null ||
      files.length !== (auth?.files?.length ?? 0) ||
      entries.length !== (compat?.["openai-compatibility"]?.length ?? 0),
  };
}

export function parseCliproxyQueue(raw: unknown, catalog: ReturnType<typeof cliproxyCatalog>) {
  const queue = Option.getOrNull(decodeQueue(raw));
  if (queue === null) return null;
  const samples: {
    timestamp: number;
    account: CliproxyAccount;
    model: string;
    counts: CliproxyCounts;
  }[] = [];
  for (const item of queue) {
    const parsed = decodeRecord(item);
    if (Option.isNone(parsed)) continue;
    const record = parsed.value;
    const timestamp = Date.parse(record.timestamp);
    if (!Number.isFinite(timestamp) || timestamp < 0) continue;
    const index = record.auth_index?.trim();
    const known = index ? catalog.accounts.get(index) : null;
    const aliasRoute = record.alias?.includes("/")
      ? compatRoute(record.alias.split("/")[0])
      : "other";
    const route =
      known && known.route !== "other"
        ? known.route
        : aliasRoute !== "other"
          ? aliasRoute
          : providerRoute(record.provider);
    const account = known
      ? { ...known, route }
      : emptyAccount(index ? cliproxyFingerprint("local-index", index) : "unattributed", route);
    const model =
      /^[a-z0-9][a-z0-9_./:@+-]{0,159}$/i.test(record.model) &&
      record.model !== record.api_key &&
      !hasSecret(record.model, catalog.secrets)
        ? record.model
        : "";
    samples.push({
      timestamp,
      account,
      model,
      counts: {
        success: record.failed ? 0 : 1,
        failed: record.failed ? 1 : 0,
        input: record.tokens.input_tokens,
        output: record.tokens.output_tokens,
        cached: record.tokens.cache_read_tokens_present
          ? (record.tokens.cache_read_tokens ?? 0)
          : record.tokens.cached_tokens,
        reasoning: record.tokens.reasoning_tokens,
      },
    });
  }
  return { samples, incomplete: samples.length !== queue.length, full: queue.length };
}
