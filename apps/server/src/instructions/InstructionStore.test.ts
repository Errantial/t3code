import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as InstructionService from "./InstructionService.ts";
import { InstructionStore } from "./InstructionStore.ts";

it.effect("stores a per-environment profile and filters unknown file ids", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const path = yield* Path.Path;
    const store = new InstructionStore(root, root, "environment-1");
    const shared = store.putFile({
      scope: "project",
      projectId: "project-1",
      title: "Shared",
      content: "shared",
    });
    const env = store.putFile({
      scope: "project",
      projectId: "project-1",
      title: "Env",
      content: "environment",
    });
    const target = path.join(root, "AGENTS.md");
    const targets = [{ provider: "custom", scope: "project", path: target }] as const;
    store.setSync({ fileId: shared.id, targets });
    store.setSync({ fileId: env.id, targets });
    assert.include(yield* fileSystem.readFileString(target), "shared");

    const profile = store.setProfile({
      projectId: "project-1",
      mode: "per-environment",
      shared: [shared.id, "missing"],
      environments: { "environment-1": [env.id, "missing"] },
    });
    assert.include(yield* fileSystem.readFileString(target), "environment");
    assert.deepEqual(profile.shared, [shared.id]);
    assert.deepEqual(profile.environments["environment-1"], [env.id]);
    assert.equal(store.profile("project-1").mode, "per-environment");
    assert.deepEqual(store.profile("unset").shared, []);
    assert.equal(store.snapshot().profiles["project-1"]?.mode, "per-environment");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("materialize stops on drift unless forced", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const store = new InstructionStore(root, root);
    const target = path.join(root, "AGENTS.md");
    const file = store.putFile({ scope: "global", title: "Rules", content: "first" });
    store.setSync({
      fileId: file.id,
      targets: [{ provider: "custom", scope: "global", path: target }],
    });
    assert.include(yield* fileSystem.readFileString(target), "first");

    yield* fileSystem.writeFileString(target, "edited locally");
    const stopped = store.materializeAll();
    assert.equal(stopped.written.length, 0);
    assert.deepEqual(stopped.conflicts, [{ fileId: file.id, path: target }]);
    assert.equal(yield* fileSystem.readFileString(target), "edited locally");

    const forced = store.materializeAll({ force: true });
    assert.equal(forced.conflicts.length, 0);
    assert.equal(forced.written.length, 1);
    assert.include(yield* fileSystem.readFileString(target), "first");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("removing a sync deletes only files the store still owns", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const store = new InstructionStore(root, root);
    const owned = path.join(root, "AGENTS.md");
    const edited = path.join(root, "CLAUDE.md");
    const file = store.putFile({ scope: "global", title: "Rules", content: "rules" });
    const sync = store.setSync({
      fileId: file.id,
      targets: [
        { provider: "custom", scope: "global", path: owned },
        { provider: "custom", scope: "global", path: edited },
      ],
    });
    assert.isTrue(yield* fileSystem.exists(owned));
    yield* fileSystem.writeFileString(edited, "locally edited");

    store.removeSync(sync.id);

    assert.isFalse(yield* fileSystem.exists(owned));
    assert.equal(yield* fileSystem.readFileString(edited), "locally edited");
    assert.deepEqual(store.snapshot().syncs, []);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("changing sync targets removes generated files at dropped targets", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const store = new InstructionStore(root, root);
    const first = path.join(root, "AGENTS.md");
    const second = path.join(root, "CLAUDE.md");
    const file = store.putFile({ scope: "global", title: "Rules", content: "rules" });
    const sync = store.setSync({
      fileId: file.id,
      targets: [{ provider: "custom", scope: "global", path: first }],
    });
    store.setSync({
      id: sync.id,
      fileId: file.id,
      targets: [{ provider: "custom", scope: "global", path: second }],
    });

    assert.isFalse(yield* fileSystem.exists(first));
    assert.isTrue(yield* fileSystem.exists(second));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("restores generated targets when committing the instruction index fails", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const store = new InstructionStore(root, root);
    const original = path.join(root, "AGENTS.md");
    const replacement = path.join(root, "CLAUDE.md");
    const indexPath = path.join(root, "index.json");
    const savedIndex = path.join(root, "index.saved");
    const file = store.putFile({ scope: "global", title: "Rules", content: "rules" });
    const sync = store.setSync({
      fileId: file.id,
      targets: [{ provider: "custom", scope: "global", path: original }],
    });
    const contents = yield* fileSystem.readFileString(original);
    yield* fileSystem.rename(indexPath, savedIndex);
    yield* fileSystem.makeDirectory(indexPath);

    assert.throws(() =>
      store.setSync({
        id: sync.id,
        fileId: file.id,
        targets: [{ provider: "custom", scope: "global", path: replacement }],
      }),
    );

    yield* fileSystem.remove(indexPath);
    yield* fileSystem.rename(savedIndex, indexPath);
    assert.equal(yield* fileSystem.readFileString(original), contents);
    assert.isFalse(yield* fileSystem.exists(replacement));
    assert.deepEqual(store.snapshot().syncs, [sync]);
    assert.isFalse(store.snapshot().targets[file.id]?.[0]?.drift);
    assert.deepEqual(new InstructionStore(root, root).snapshot().syncs, [sync]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rolls back an interrupted sync when a new store opens", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-instructions-" });
    const store = new InstructionStore(root, root);
    const target = path.join(root, "AGENTS.md");
    const file = store.putFile({ scope: "global", title: "Rules", content: "rules" });
    store.setSync({
      fileId: file.id,
      targets: [{ provider: "custom", scope: "global", path: target }],
    });
    const before = yield* fileSystem.readFileString(target);
    const after = "interrupted sync";
    const mode = 0o666 & ~process.umask();
    const contents = (text: string) => ({ bytes: Buffer.from(text).toString("base64"), mode });
    const journal = path.join(root, "sync-journal.json");
    yield* fileSystem.writeFileString(
      journal,
      JSON.stringify({
        id: "interrupted",
        changes: [{ path: target, before: contents(before), after: contents(after) }],
      }),
    );
    yield* fileSystem.writeFileString(target, after);

    const reopened = new InstructionStore(root, root);
    assert.isFalse(reopened.snapshot().targets[file.id]?.[0]?.drift);
    assert.equal(yield* fileSystem.readFileString(target), before);
    assert.isFalse(yield* fileSystem.exists(journal));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("uses the configured environment identity for instruction targets", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const environmentIdPath = path.join(config.baseDir, "dev", "environment-id");
    const oldPath = path.join(config.baseDir, "userdata", "environment-id");
    for (const [file, id] of [
      [environmentIdPath, "dev-id"],
      [oldPath, "previous-id"],
    ] as const) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, id);
    }
    const { store } = yield* InstructionService.InstructionService.pipe(
      Effect.provide(InstructionService.layer),
      Effect.provideService(ServerConfig.ServerConfig, { ...config, environmentIdPath }),
    );
    const file = store.putFile({ title: "Development rules", content: "development" });
    const devTarget = path.join(config.baseDir, "for-development.md");
    const oldTarget = path.join(config.baseDir, "for-previous.md");
    store.setSync({
      fileId: file.id,
      targets: [
        { provider: "custom", scope: "project", environmentId: "dev-id", path: devTarget },
        { provider: "custom", scope: "project", environmentId: "previous-id", path: oldTarget },
      ],
    });
    assert.isTrue(yield* fs.exists(devTarget));
    assert.isFalse(yield* fs.exists(oldTarget));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "instruction-identity-" }).pipe(
        Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reconciles owned files when a change moves an instruction out of its profile", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "instruction-profile-move-" });
    const store = new InstructionStore(root, root);
    const file = store.putFile({
      scope: "project",
      projectId: "source",
      title: "Rules",
      content: "Managed rules",
    });
    const owned = path.join(root, "AGENTS.md");
    const edited = path.join(root, "CLAUDE.md");
    store.setSync({
      fileId: file.id,
      targets: [owned, edited].map((path) => ({ provider: "custom", scope: "project", path })),
    });
    store.setProfile({ projectId: "excluded", mode: "shared", shared: [], environments: {} });
    yield* fs.writeFileString(edited, "Local changes");

    store.putFile({ ...file, projectId: "excluded" });
    assert.isFalse(yield* fs.exists(owned));
    assert.equal(yield* fs.readFileString(edited), "Local changes");

    store.putFile({ ...file, projectId: "source" });
    assert.include(yield* fs.readFileString(owned), "Managed rules");
    assert.equal(yield* fs.readFileString(edited), "Local changes");
  }).pipe(Effect.provide(NodeServices.layer)),
);
