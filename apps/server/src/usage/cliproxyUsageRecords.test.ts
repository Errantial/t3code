import { describe, expect, it } from "vite-plus/test";
import { cliproxyCatalog, parseCliproxyQueue } from "./cliproxyUsageRecords.ts";

const first = "go-entire-secret-a1b2";
const second = "go-entire-secret-c3d4";
const management = "test-management-secret";
const timestamp = "2026-12-11T12:00:00.123456Z";
const compatibility = {
  "openai-compatibility": [
    {
      name: "OpenCode Go",
      prefix: "go",
      "base-url": "https://example.com/v1",
      "api-key-entries": [
        { "auth-index": "index-one", "api-key": first },
        { "auth-index": "index-two", "api-key": second },
      ],
    },
  ],
};
const credentials = {
  files: [
    {
      auth_index: "oauth-index",
      provider: "codex",
      account_type: "oauth",
      email: "user@example.com",
      id_token: { chatgpt_account_id: "workspace-id" },
      access_token: "full-access-token",
      quota: { observed_at: timestamp, signals: { "X-Codex-Primary-Used-Percent": "33" } },
    },
    {
      auth_index: "index-two",
      provider: "openai-compatibility",
      account_type: "api_key",
      account: second,
    },
  ],
};

function record(auth_index: string, failed = false) {
  return {
    auth_index,
    timestamp,
    failed,
    provider: "openai-compatibility",
    alias: "go/kimi-k2",
    model: "kimi-k2",
    api_key: "full-proxy-client-key",
    source: "source-with-secret",
    access_token_sha256: "upstream-access-hash",
    tokens: {
      input_tokens: 50,
      output_tokens: 20,
      reasoning_tokens: 4,
      cached_tokens: 18,
      cache_read_tokens: 15,
      cache_read_tokens_present: true,
    },
  };
}

describe("CLIProxy v8 usage queue", () => {
  it("joins both Go keys by auth index and projects only sanitized account and usage fields", () => {
    const catalog = cliproxyCatalog(compatibility, credentials, management);
    const batch = parseCliproxyQueue(
      [
        record("index-one"),
        record("index-two", true),
        {
          ...record("oauth-index"),
          provider: "codex",
          alias: "gpt-5",
          model: "gpt-5",
        },
        { ...record("index-one"), model: first },
      ],
      catalog,
    )!;
    const [one, two, oauth, redacted] = batch.samples;
    expect(one?.account).toMatchObject({ route: "go", keyNumber: 1, keySuffix: "a1b2" });
    expect(two?.account).toMatchObject({ route: "go", keyNumber: 2, keySuffix: "c3d4" });
    expect(one?.account.fingerprint).not.toEqual(two?.account.fingerprint);
    expect(one?.counts).toEqual({
      success: 1,
      failed: 0,
      input: 50,
      output: 20,
      reasoning: 4,
      cached: 15,
    });
    expect(two?.counts.failed).toBe(1);
    expect(oauth?.account).toMatchObject({
      label: "user@example.com",
      route: "codex",
      quota: { usedPercent: 33, observedAt: Date.parse(timestamp) },
    });
    expect(redacted?.model).toBe("");
    for (const secret of [
      first,
      second,
      management,
      "full-access-token",
      "full-proxy-client-key",
      "source-with-secret",
      "upstream-access-hash",
      "workspace-id",
    ]) {
      expect(JSON.stringify(batch)).not.toContain(secret);
    }
  });

  it("uses only proven cross-machine identity and preserves distinct unmapped indexes", () => {
    const catalog = cliproxyCatalog(compatibility, credentials, management);
    const otherHost = cliproxyCatalog(
      {
        "openai-compatibility": [
          {
            name: "Go on server2",
            prefix: "go",
            "base-url": "https://example.com/v1/",
            "api-key-entries": [{ "auth-index": "different-idx", "api-key": first }],
          },
        ],
      },
      { files: [] },
      management,
    );
    expect(otherHost.accounts.get("different-idx")?.fingerprint).toEqual(
      catalog.accounts.get("index-one")?.fingerprint,
    );
    const batch = parseCliproxyQueue(
      [record("removed-one"), record("removed-two"), record(""), { bad: true }],
      catalog,
    )!;
    expect(batch.incomplete).toBe(true);
    expect(batch.samples.map(({ account }) => account.fingerprint)).toEqual([null, null, null]);
    expect(new Set(batch.samples.map(({ account }) => account.id)).size).toBe(3);
    expect(parseCliproxyQueue({ usage: {} }, catalog)).toBeNull();
  });
});
