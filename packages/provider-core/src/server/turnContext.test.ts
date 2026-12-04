import { assert, describe, it } from "@effect/vitest";
import { insertTurnContext, truncateTurnContextText } from "./turnContext.ts";

describe("truncateTurnContextText", () => {
  it("cuts on a UTF-8 boundary", () => {
    assert.equal(truncateTurnContextText("éé", 3), "é");
    assert.equal(truncateTurnContextText("abc", 10), "abc");
    assert.equal(truncateTurnContextText("abc", 0), "");
  });
});

describe("turnContext delivery forms", () => {
  it("leaves a prompt identical when there is no context", () => {
    assert.equal(insertTurnContext("/compact", []), "/compact");
    assert.equal(insertTurnContext("hello", []), "hello");
  });

  it("prepends by default and keeps a slash command first when asked", () => {
    const entries = [{ key: "files", trust: "trusted" as const, text: "role" }];
    assert.match(
      insertTurnContext("hello", entries),
      /^<t3_turn_context[^>]*>\nrole\n<\/t3_turn_context>\n\nhello$/u,
    );
    const command = insertTurnContext("/review the diff", entries, { afterSlashCommand: true });
    assert.match(
      command,
      /^\/review\n\n<t3_turn_context[^>]*>\nrole\n<\/t3_turn_context> the diff$/u,
    );
    const bare = insertTurnContext("/compact", entries, { afterSlashCommand: true });
    assert.match(bare, /^\/compact\n\n<t3_turn_context/u);
  });
});
