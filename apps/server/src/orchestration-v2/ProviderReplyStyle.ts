import type { ChatReplyStyle } from "@t3tools/contracts";

const INSTRUCTIONS: Record<ChatReplyStyle, string> = {
  concise:
    "For this reply only, be terse and direct. Cut filler, repetition, and routine narration. Use short sentences or clear fragments; drop articles only when unambiguous. Preserve technical details, code, exact errors, numbers, and important caveats. Use full explanations where brevity would make instructions unclear or unsafe. Follow the user's explicit format and detail requests.",
  normal:
    "For this reply, use normal prose and the level of detail the user asks for; do not carry over a prior request to use Caveman mode.",
};

export function applyProviderReplyStyle(text: string, style: ChatReplyStyle | undefined): string {
  // Provider slash commands must reach the adapter unchanged.
  if (style === undefined || text.trimStart().startsWith("/")) return text;
  return `${text}\n\n<T3ReplyStyle>\n${INSTRUCTIONS[style]}\n</T3ReplyStyle>`;
}
