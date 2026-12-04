/** Who authored a context entry; adapters map this to their own trust model. */
export type TurnContextTrust = "trusted" | "untrusted";

/**
 * One neutral block handed to every provider adapter. Adapters decide where it
 * rides: Codex keys it into `additionalContext`, Claude leads the prompt text,
 * ACP-based providers prefix the prompt.
 */
export interface TurnContextEntry {
  readonly key: string;
  readonly trust: TurnContextTrust;
  readonly text: string;
}

const encoder = new TextEncoder();

/** Truncates on a UTF-8 boundary so a byte budget cannot split a character. */
export function truncateTurnContextText(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
    } catch {
      end -= 1;
    }
  }
  return "";
}

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The shared prompt form used by Claude and ACP-based providers. */
function turnContextPromptBlock(entries: ReadonlyArray<TurnContextEntry>): string {
  return entries
    .map(
      (entry) =>
        `<t3_turn_context key="${escapeAttribute(entry.key)}" trust="${entry.trust}">\n${entry.text}\n</t3_turn_context>`,
    )
    .join("\n\n");
}

/**
 * Prepends a context block. With `afterSlashCommand`, a native slash command
 * keeps the first token so providers still recognize it; the context follows
 * the command and precedes its arguments.
 */
export function insertTurnContext(
  prompt: string,
  entries: ReadonlyArray<TurnContextEntry> | undefined,
  options: { readonly afterSlashCommand?: boolean } = {},
): string {
  if (entries === undefined || entries.length === 0) return prompt;
  const block = turnContextPromptBlock(entries);
  if (!options.afterSlashCommand) return `${block}\n\n${prompt}`;
  const leading = prompt.length - prompt.trimStart().length;
  const trimmed = prompt.trimStart();
  if (!trimmed.startsWith("/")) return `${block}\n\n${prompt}`;
  const commandEnd = trimmed.search(/\s/);
  if (commandEnd === -1) return `${prompt}\n\n${block}`;
  const command = trimmed.slice(0, commandEnd);
  const rest = trimmed.slice(commandEnd);
  return `${prompt.slice(0, leading)}${command}\n\n${block}${rest}`;
}
