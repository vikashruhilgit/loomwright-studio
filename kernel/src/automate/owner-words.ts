// D137: the owner never handles kernel internals. A run coordinator's or Manager's words reach the owner on cards,
// notifications and the messaging gateway; when Studio builds one of those from an agent's text, it passes the text
// through `ownerWords` first.
//
// The rule is mechanical, so the result is predictable (and testable), never a model's rewrite:
// - a fenced code block is dropped whole;
// - a sentence (or list line) that names an internal, as an inline code span or bare, is dropped whole. Internals are
//   a plugin slash command or one with arguments (`/loomwright:automate …`, `/automate --resume x`; a bare `/verify`
//   only names a feature), a shell command line (`bash …`, `git …`, `gh …`), a script (`*.sh`),
//   a script invocation (`scripts/a.sh`, `bash a.sh`; a bare `app.ts` only names a file), a command flag (`--resume`),
//   a hook or tool name (`PreToolUse`, `loomwright_run_state`, `kernel_notify`,
//   `lane-status`), and an absolute or home path. A sentence that tells the owner to run or paste one is exactly the
//   step the owner must never be handed (live, 2026-12-17: "run `/loomwright:automate --resume …` again", "Check what
//   `loomwright_run_state` rejects");
// - any other code span loses its backticks, and a relative path inside one is cut to its file name;
// - a `**Details**` section (the coordinator's own step log) is dropped.
// What was dropped is counted, so a caller can say so ("Studio left out N technical lines"). The agent's own words
// stay in its session transcript (Sessions), unchanged.
//
// Pure, builtins only: the CLI-safe parts may import it.

/** A shell command word an owner-facing line never asks the owner to run. */
const COMMAND_WORDS = /^(?:bash|sh|zsh|git|gh|npm|npx|node|claude|cat|sed|grep|ls|cd|rm|mv|cp|jq|curl|sqlite3|make|python3?)\b/;
/** A hook event name (Claude Code's). */
const HOOK_NAMES = /\b(?:PreToolUse|PostToolUse|SessionStart|SessionEnd|SubagentStop|UserPromptSubmit|PreCompact)\b/;

/** Whether the inside of a code span (or a bare token) is an internal the owner never handles. Pure. */
export function isInternal(span: string): boolean {
  const s = span.trim();
  if (s === "") return false;
  if (/^\/[a-z][\w-]*:[\w-]+/.test(s)) return true; // a slash command with a plugin prefix
  if (/^\/[a-z][\w-]*\s+\S/.test(s)) return true; // a slash command with arguments (a bare `/verify` only names a feature)
  if (COMMAND_WORDS.test(s)) return true;
  // A script invocation: a script with a folder (`scripts/a.sh`, `./run.py`) or a command line around it. A bare file
  // name (`app.ts`) only names a file a question is about, so it stays.
  if (/\.(?:sh|py|js|ts)\b/.test(s) && (s.includes("/") || /\s/.test(s))) return true;
  if (/(?:^|\s)--[a-z]/.test(s)) return true; // a command flag
  if (HOOK_NAMES.test(s)) return true;
  if (/^(?:\/[^\s/]+\/|~\/)/.test(s)) return true; // an absolute or home path
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(s)) return true; // a snake_case tool, reason or hook name
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(s) && !/\.\w+$/.test(s)) return /^(?:lane|meta|run|resume|init|pick|closeout|fleet|automate|trail|runfile|backlog|plan|wave)-/.test(s); // a helper subcommand
  return false;
}

/** A bare internal in prose (outside code spans): a plugin slash command, a script with a folder, or an absolute or home path. */
const BARE_INTERNAL = /(?:^|\s)\/[a-z][\w-]*:[\w-]+|\b[\w.-]+\/[\w./-]*\.sh\b|(?:^|\s)(?:\/Users|\/home|~)\/\S+/;

/** `text`'s sentences, each with its trailing space. A list line is one sentence per sentence inside it. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.!?:])\s+(?=[A-Z*(\d"'])/);
}

/** One sentence in owner words, or `null` when it names an internal. */
function ownerSentence(sentence: string): string | null {
  const spans = [...sentence.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] as string);
  if (spans.some(isInternal)) return null;
  const prose = sentence.replace(/`[^`\n]*`/g, " ");
  if (BARE_INTERNAL.test(prose) || HOOK_NAMES.test(prose)) return null;
  return sentence.replace(/`([^`\n]+)`/g, (_m, inner: string) => (inner.indexOf("/", 1) > 0 ? (inner.split("/").pop() as string) : inner));
}

/** `text` in owner words, and how many lines or sentences were left out. Pure. */
export interface OwnerWords {
  readonly text: string;
  readonly dropped: number;
}

/** A `Details` heading: `**Details**`, `## Details`, `Details:`. */
const DETAILS_HEADING = /^\s*(?:#{1,6}\s*|\*\*)?details(?:\*\*)?\s*:?\s*$/i;

/** `text` (an agent's message) with every internal left out (see the header). Pure. */
export function ownerWords(text: string): OwnerWords {
  let dropped = 0;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fenced = false;
  let details = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (!fenced) dropped += 1;
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (DETAILS_HEADING.test(line)) {
      details = true;
      dropped += 1;
      continue;
    }
    if (details) {
      // A details section runs to the next heading.
      if (/^\s*(?:#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(line)) details = false;
      else {
        if (line.trim() !== "") dropped += 1;
        continue;
      }
    }
    const bullet = /^(\s*(?:[-*]|\d+\.)\s+)/.exec(line)?.[1] ?? "";
    const body = line.slice(bullet.length);
    const kept: string[] = [];
    for (const s of sentences(body)) {
      const owner = ownerSentence(s);
      if (owner === null) dropped += 1;
      else kept.push(owner);
    }
    if (kept.length === 0 && body.trim() !== "") continue;
    out.push(`${bullet}${kept.join(" ")}`);
  }
  // No run of blank lines left behind, and no heading left with nothing under it.
  const tidy: string[] = [];
  for (const line of out) {
    if (line.trim() === "" && (tidy.length === 0 || tidy[tidy.length - 1]?.trim() === "")) continue;
    tidy.push(line);
  }
  while (tidy.length > 0 && (tidy[tidy.length - 1]?.trim() === "" || /^\s*(?:#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(tidy[tidy.length - 1] as string))) tidy.pop();
  return { text: tidy.join("\n").trim(), dropped };
}

/** The line a caller adds after `ownerWords` text that left something out, or `""`. Pure. */
export function droppedNote(dropped: number): string {
  if (dropped === 0) return "";
  return `(Studio left out ${dropped} technical ${dropped === 1 ? "line" : "lines"}: commands, file paths and tool names. The full text is in the session's transcript.)`;
}

/** `text` in owner words with the dropped note on its own last line; a placeholder when nothing is left. Pure. */
export function ownerMessage(text: string): string {
  const w = ownerWords(text);
  const note = droppedNote(w.dropped);
  if (w.text === "") return note === "" ? "" : `(Only technical details: commands, file paths and tool names. Studio left them out; the full text is in the session's transcript.)`;
  return note === "" ? w.text : `${w.text}\n${note}`;
}

/**
 * D137: the rule every kernel run session and Manager wake is told, for text the owner reads (a final report, a
 * question, an escalation's reason or recommendation, a notification): outcome plus the decision needed, in plain
 * words, with internals kept out. The kernel's formatter (`ownerWords`) still strips what slips through.
 */
export const OWNER_WORDING_RULE =
  "When you write for the owner (your final report, a question, an escalation's reason or recommendation, a notification), say what happened and what decision is needed, in plain words. The owner uses Studio, never a terminal: never give them a command, script, flag, hook or tool name, or file path to run, paste or check, and never ask them to fix something by hand in the checkout. Name the outcome and the Studio control instead (Retry, Resume, Reply, Approve or Deny on the card, merge the pull request). If something only an engineer can fix is wrong, say plainly that Studio or Loomwright needs a fix and what it blocks; Studio's own records keep the technical detail.";
