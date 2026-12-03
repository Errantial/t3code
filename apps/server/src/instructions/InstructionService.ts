import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodePath from "node:path";

import * as ServerConfig from "../config.ts";
import { InstructionStore } from "./InstructionStore.ts";

export class InstructionService extends Context.Service<
  InstructionService,
  { readonly store: InstructionStore }
>()("t3/instructions/InstructionService") {}

export const layer = Layer.effect(
  InstructionService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return InstructionService.of({
      store: new InstructionStore(NodePath.join(config.stateDir, "instructions")),
    });
  }),
);
