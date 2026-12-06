const MODEL_FAMILIES = [
  [/^(?:gpt-|o\d|codex)/, "openai"],
  [/^claude-/, "anthropic"],
  [/^gemini-/, "gemini"],
  [/^deepseek-/, "deepseek"],
  [/^kimi-/, "kimi"],
  [/^qwen/, "qwen"],
  [/^glm-/, "zai"],
  [/^minimax-/, "minimax"],
  [/^grok-/, "xai"],
  [/^mimo-/, "mimo"],
  [/^longcat-/, "longcat"],
  [/^step-/, "stepfun"],
  [/^(?:hy(?:\d|[-.]|$)|hunyuan)/, "hunyuan"],
  [/^lfm/, "liquid"],
  [/^(?:mistral|devstral|codestral)/, "mistral"],
  [/^llama/, "meta"],
] as const;

export type ModelBrand = (typeof MODEL_FAMILIES)[number][1];

const ROUTING_PREFIXES = new Set([
  "cliproxy",
  "go",
  "rl",
  "ablit",
  "nano",
  "lfm",
  "opencode-go",
  "opencode",
  "openrouter",
  "orca",
]);

const VENDOR_BRANDS = new Map<string, ModelBrand>([
  ["openai", "openai"],
  ["anthropic", "anthropic"],
  ["google", "gemini"],
  ["deepseek", "deepseek"],
  ["moonshotai", "kimi"],
  ["moonshot", "kimi"],
  ["qwen", "qwen"],
  ["alibaba", "qwen"],
  ["z-ai", "zai"],
  ["zhipu", "zai"],
  ["zhipuai", "zai"],
  ["minimax", "minimax"],
  ["x-ai", "xai"],
  ["xai", "xai"],
  ["xiaomi", "mimo"],
  ["meituan", "longcat"],
  ["stepfun", "stepfun"],
  ["tencent", "hunyuan"],
  ["liquid", "liquid"],
  ["liquidai", "liquid"],
  ["mistralai", "mistral"],
  ["mistral", "mistral"],
  ["meta-llama", "meta"],
  ["meta", "meta"],
]);

function brandFromModel(value: string): ModelBrand | null {
  const segments = value.trim().toLowerCase().split("/");
  let vendor: ModelBrand | undefined;
  while (segments.length > 1) {
    const prefix = segments[0]!;
    const hint = VENDOR_BRANDS.get(prefix);
    if (!hint && !ROUTING_PREFIXES.has(prefix)) break;
    vendor = hint ?? vendor;
    segments.shift();
  }
  const family = segments.join("/").split("·")[0]!.trim().replaceAll(/\s+/g, "-");
  return MODEL_FAMILIES.find(([pattern]) => pattern.test(family))?.[1] ?? vendor ?? null;
}

export function resolveModelBrand(model: {
  slug: string;
  name?: string | undefined;
  subProvider?: string | undefined;
}): ModelBrand | null {
  return (
    brandFromModel(model.slug) ??
    brandFromModel(model.name ?? "") ??
    VENDOR_BRANDS.get(model.subProvider?.trim().toLowerCase() ?? "") ??
    null
  );
}
