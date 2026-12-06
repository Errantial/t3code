import { expect, it } from "vite-plus/test";
import { resolveModelBrand, type ModelBrand } from "./modelBrand";

it.each<[string, ModelBrand | null]>([
  ["cliproxy/gpt-6.2-sol", "openai"],
  ["cliproxy/gpt-6-luna", "openai"],
  ["cliproxy/claude-opus-5-5", "anthropic"],
  ["cliproxy/claude-fable-5-2", "anthropic"],
  ["cliproxy/go/deepseek-v4.1-flash", "deepseek"],
  ["cliproxy/go/deepseek-v4-pro", "deepseek"],
  ["cliproxy/go/glm-5.4", "zai"],
  ["cliproxy/go/glm-5.3-flash", "zai"],
  ["cliproxy/go/kimi-k3.1-pro", "kimi"],
  ["cliproxy/go/kimi-k3", "kimi"],
  ["cliproxy/go/qwen4-max", "qwen"],
  ["cliproxy/go/minimax-m4", "minimax"],
  ["cliproxy/go/minimax-m3.1-flash", "minimax"],
  ["cliproxy/go/mimo-v2.6-pro", "mimo"],
  ["cliproxy/go/longcat-2.5", "longcat"],
  ["cliproxy/go/step-5", "stepfun"],
  ["cliproxy/go/hy4", "hunyuan"],
  ["cliproxy/go/gemini-4-argon", "gemini"],
  ["cliproxy/go/grok-4.7", "xai"],
  ["cliproxy/rl/deepseek-v4.1-flash-abliterated-fast", "deepseek"],
  ["cliproxy/rl/kimi-k3.1-pro-abliterated", "kimi"],
  ["cliproxy/rl/qwen4-35b-abliterated", "qwen"],
  ["cliproxy/rl/ergo-1.0", null],
  ["cliproxy/ablit/abliterated-model-large-v2", null],
  ["cliproxy/nano/z-ai/glm-5.3-uncensored", "zai"],
  ["cliproxy/nano/deepseek/deepseek-v4.1-flash-uncensored", "deepseek"],
  ["cliproxy/nano/orca/orcacyber-inkling-2-mini", null],
  ["cliproxy/lfm/lfm2.5-24b-a2b", "liquid"],
  ["cliproxy/lfm/lfm3-vl-2b", "liquid"],
  ["opencode-go/beam-contributor", null],
  ["opencode-go/subq-savant-1.4-free", null],
  ["default", null],
  ["OPENCode/OPENROUTER/OpenAI/O3-mini", "openai"],
  ["codex-mini", "openai"],
  ["opencode-go/go/mistral-large", "mistral"],
  ["openrouter/mistralai/devstral-small", "mistral"],
  ["codestral-latest", "mistral"],
  ["openrouter/meta-llama/llama-4", "meta"],
  ["hunyuan-turbo", "hunyuan"],
  ["hy-turbo", "hunyuan"],
  ["nano/z-ai/custom", "zai"],
  ["nano/deepseek/custom", "deepseek"],
])("resolves %s to %s", (slug, brand) => {
  expect(resolveModelBrand({ slug })).toBe(brand);
});

it("prefers the slug, then the display name, then a vendor hint", () => {
  expect(resolveModelBrand({ slug: "cliproxy/gpt-6-luna", name: "Claude Opus" })).toBe("openai");
  expect(resolveModelBrand({ slug: "custom", name: "KIMI-K3.1-PRO · Go", subProvider: "Go" })).toBe(
    "kimi",
  );
  expect(resolveModelBrand({ slug: "custom", name: "Gemini 4" })).toBe("gemini");
  expect(resolveModelBrand({ slug: "custom", name: "Custom model", subProvider: "DeepSeek" })).toBe(
    "deepseek",
  );
  expect(resolveModelBrand({ slug: "default", name: "Default", subProvider: "Go" })).toBeNull();
});
