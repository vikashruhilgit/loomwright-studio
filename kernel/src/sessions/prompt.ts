// A session's prompt is only text (D301): the model gets the words the kernel put together, and nothing that they name.
//
// - The words go as they are, followed by a fixed line of Studio's as a part of its own.
// - A prompt that is a command, such as a Loomwright run's, has to be the last part, or it wouldn't run. There two backslashes
//   go in front of an "@" that begins a word: a command that takes its words apart as a shell does uses one of them up. An "@" within
//   a word, as in an address or a path, stays as it is.
// - `test/prompt-is-text.test.ts` holds the bundled program to it, so an update of the SDK can't change it unnoticed.
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/** A picture beside the words, for a session that only reads what the owner sent (D302). */
export interface SessionPicture {
  readonly type: "image/png" | "image/jpeg" | "image/webp";
  /** As base64. */
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

export const LAST_LINE = "(End of the message from Studio.)";

/** As the bundled program tells a command: by its first character. */
const isCommand = (prompt: string): boolean => prompt.startsWith("/");

export function userMessage(prompt: string, uuid: string, pictures: readonly SessionPicture[] = []): SDKUserMessage {
  const content = isCommand(prompt) ? prompt.replace(/(?<![\w.+/:=-])@/g, "\\\\@") : [{ type: "text" as const, text: prompt }, ...pictures.map(({ type, data }) => ({ type: "image" as const, source: { type: "base64" as const, media_type: type, data } })), { type: "text" as const, text: LAST_LINE }];
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid: uuid as SDKUserMessage["uuid"] };
}
