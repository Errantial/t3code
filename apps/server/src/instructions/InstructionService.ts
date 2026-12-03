import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { type InstructionStore, instructionStoreFor } from "./InstructionStore.ts";

export class InstructionService extends Context.Service<
  InstructionService,
  { readonly store: InstructionStore }
>()("t3/instructions/InstructionService") {}

export const layer = Layer.effect(
  InstructionService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return InstructionService.of({
      store: instructionStoreFor(path.join(config.baseDir, "instructions")),
    });
  }),
);
