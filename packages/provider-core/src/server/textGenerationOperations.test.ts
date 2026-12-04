import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

// regression: #23726 a reply that echoes the schema key replaced the seed title with "title"
it.effect("fails a thread title reply that is only the schema key", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(request, "Stub", '{"title":"title","needsRefinement":false}'),
    );

    const outcome = yield* textGeneration
      .generateThreadTitle({
        cwd: process.cwd(),
        message: "$implement Issue #140",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-haiku-4-5",
        },
      })
      .pipe(Effect.match({ onFailure: (error) => error, onSuccess: (result) => result }));

    assert.instanceOf(outcome, TextGenerationError);
    assert.strictEqual(outcome.operation, "generateThreadTitle");
  }),
);

it.effect("decodes a valid status estimate and rounds the percentage", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(
        request,
        "Stub",
        '{"percent":42.6,"status":"Running the test suite","details":"Checking unit tests."}',
      ),
    );

    const result = yield* textGeneration.generateStatusEstimate({
      cwd: process.cwd(),
      summary: "User: fix tests\nRecent activity: ran pnpm test",
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "anthropic/claude-haiku-4-5",
      },
    });

    assert.strictEqual(result.percent, 43);
    assert.strictEqual(result.status, "Running the test suite");
    assert.strictEqual(result.details, "Checking unit tests.");
  }),
);

it.effect("rejects a status estimate outside the percentage range", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(request, "Stub", '{"percent":130,"status":"Almost done"}'),
    );

    const outcome = yield* textGeneration
      .generateStatusEstimate({
        cwd: process.cwd(),
        summary: "User: fix tests",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-haiku-4-5",
        },
      })
      .pipe(Effect.match({ onFailure: (error) => error, onSuccess: (result) => result }));

    assert.instanceOf(outcome, TextGenerationError);
    assert.strictEqual(outcome.operation, "generateStatusEstimate");
  }),
);

it.effect("rejects extra keys in a status estimate", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(request, "Stub", '{"percent":40,"status":"Working","surprise":true}'),
    );

    const outcome = yield* textGeneration
      .generateStatusEstimate({
        cwd: process.cwd(),
        summary: "User: fix tests",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-haiku-4-5",
        },
      })
      .pipe(Effect.match({ onFailure: (error) => error, onSuccess: (result) => result }));

    assert.instanceOf(outcome, TextGenerationError);
    assert.strictEqual(outcome.operation, "generateStatusEstimate");
  }),
);
