// D137: the owner never handles kernel internals. A run coordinator's or Manager's words reach the owner on cards,
// notifications and the messaging gateway; when Studio builds one of those from an agent's text, it passes the text
// through `ownerWords` first.
//
// The rule is mechanical, so the result is predictable (and testable), never a model's rewrite:
// - a fenced code block is dropped whole;
// - a sentence (or list line) that names an internal, as an inline code span or bare, is dropped whole. Internals are
//   a plugin slash command or one with arguments (`/loomwright:automate …`, `/automate --resume x`; a bare `/verify`
//   only names a feature), a shell command line (`bash …`, `git show …`, `gh pr …`), a shell script (any `*.sh`), a
//   script invocation of another kind (`scripts/fix.py`, `node build.js`; a bare `app.ts` only names a source file),
//   a slash command or a command span given as an instruction ("Run /automate again", "Run `docker system prune`",
//   also when split over two lines: "run this again:" then `/automate`), a command flag (`--resume`), a hook or tool name (`PreToolUse`, `loomwright_run_state`, `kernel_notify`,
//   `lane-status`), and an absolute or home path. A code span is judged whole (`isInternal`); bare prose is judged
//   token by token (`proseInternal`), with a narrower snake_case and kebab-case test, so a run state written bare
//   (`awaiting_merge`) or an ordinary hyphenated word stays, and with command lines recognised by their subcommand
//   (`git show`, not "the git history"). A sentence that tells the owner to run or paste one is exactly the
//   step the owner must never be handed (live, 2026-12-17: "run `/loomwright:automate --resume …` again", "Check what
//   `loomwright_run_state` rejects");
// - any other code span loses its backticks, and a relative path inside one is cut to its file name;
// - a `**Details**` section (the coordinator's own step log) is dropped.
// What was dropped is counted, so a caller can say so ("Studio left out N technical lines"). The agent's own words
// stay in its session transcript (Sessions), unchanged.
//
// Pure, builtins only: the CLI-safe parts may import it.

/** A shell command word an owner-facing line never asks the owner to run. */
const COMMAND_WORDS =
  /^(?:bash|sh|zsh|git|gh|npm|npx|pnpm|yarn|node|tsc|vitest|claude|cat|sed|awk|grep|rg|find|ls|cd|rm|rmdir|mv|cp|mkdir|touch|chmod|chown|ln|kill|pkill|killall|ps|lsof|jq|curl|wget|ssh|scp|rsync|tar|unzip|sqlite3|make|python3?|pip3?|brew|docker|kubectl|open|launchctl|defaults|codesign|xcodebuild|xcrun|sudo|export|source|echo|tail|head)\b/;
/** A hook event name (Claude Code's). */
const HOOK_NAMES = /\b(?:PreToolUse|PostToolUse|SessionStart|SessionEnd|SubagentStop|UserPromptSubmit|PreCompact)\b/;

/** Whether the inside of a code span is a command someone would run: a slash command with a prefix or arguments, a shell command line, a script or a flag. Pure. */
function isCommandSpan(s: string): boolean {
  if (/^\/[a-z][\w-]*:[\w-]+/.test(s)) return true; // a slash command with a plugin prefix
  if (/^\/[a-z][\w-]*\s+\S/.test(s)) return true; // a slash command with arguments (a bare `/verify` only names a feature)
  if (COMMAND_WORDS.test(s)) return true;
  // A shell script is always one; another script counts with a folder (`./run.py`) or a command line around it. A bare
  // source file name (`app.ts`) only names a file a question is about, so it stays.
  if (/\.sh\b/.test(s)) return true;
  if (/\.(?:py|js|ts)\b/.test(s) && (s.includes("/") || /\s/.test(s))) return true;
  return /(?:^|\s)--[a-z]/.test(s); // a command flag
}

/** Whether the inside of a code span (or a bare token) is an internal the owner never handles. Pure. */
export function isInternal(span: string): boolean {
  const s = span.trim();
  if (s === "") return false;
  if (isCommandSpan(s)) return true;
  if (HOOK_NAMES.test(s)) return true;
  if (/^(?:\/[^\s/]+\/|~\/)/.test(s)) return true; // an absolute or home path
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(s)) return true; // a snake_case tool, reason or hook name
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(s) && !/\.\w+$/.test(s)) return /^(?:lane|meta|run|resume|init|pick|closeout|fleet|automate|trail|runfile|backlog|plan|wave)-/.test(s); // a helper subcommand
  return false;
}

/** A command line in prose: a shell command word followed by what makes it a command, not a mention ("the git history"). */
const PROSE_COMMAND =
  /(?:^|[\s("'])(?:git\s+(?:show|pull|push|fetch|checkout|switch|merge|rebase|reset|stash|status|log|diff|add|commit|clone|rev-parse|worktree|branch|config|restore|cherry-pick)\b|gh\s+(?:pr|api|run|issue|repo|auth|workflow)\b|npm\s+(?:run|ci|install|test)\b|npx\s+\S|claude\s+-|sqlite3\s+\S|(?:bash|sh|zsh|python3?|node)\s+(?:-\w|\S*[./]\S*))/;

/** Loomwright helper subcommands and kernel tool prefixes, the only kebab and snake_case words judged internal in prose. */
const PROSE_HELPER = /^(?:lane-(?:status|launch|answer|remove|info|wait|fill|base-check|convert-ready|note)|meta-(?:entry|sync|publish|base)|init-check|pick-guard|resume-glob|closeout-others|fleet-closeout|runfile-write|automate-next-step|trail-pr|backlog-stamp|finalize-empty)$/;
const PROSE_TOOL = /^(?:loomwright|kernel|lane|run|meta|automate|studio|mcp)_[a-z0-9_]+$/;

/**
 * A slash command given as an instruction: a verb that tells someone to run something (in any of its forms: "Run",
 * "re-running", "launches", "Try") anywhere before a slash command in the same sentence ("Run /automate again", "You
 * should launch a new `/automate` run", "Try running `/automate` again"), backticks or not. A slash word only mentioned,
 * with no such verb before it ("the /verify row"), stays. Leaning to leave out: an owner never needs a slash command.
 */
const COMMAND_INSTRUCTION_VERB = String.raw`\b(?:re-?run|run|type|enter|invoke|execute|call|use|try|tries|tried|issue|launch|start|kick\s+off|paste)(?:s|es|ning|ing|ed|d)?\b`;
/** A command line in a code span after an instruction verb: a span of two or more words ("Run `docker system prune`"). */
/** The verbs that make a code span a command line; not "use", "try" or "start", which name an option ("Use `Keep slot`"). */
const SPAN_INSTRUCTION_VERB = String.raw`\b(?:re-?run|run|type|paste|execute|invoke|issue)(?:s|es|ning|ing|ed|d)?\b`;
const SPAN_INSTRUCTION = new RegExp(`${SPAN_INSTRUCTION_VERB}${String.raw`.*?` + "`" + String.raw`[^` + "`" + String.raw`\n]*\S\s+\S[^` + "`" + String.raw`\n]*` + "`"}`, "i");
const COMMAND_INSTRUCTION = new RegExp(COMMAND_INSTRUCTION_VERB + String.raw`.*?(?:^|[\s("'` + "`" + String.raw`])\/[a-z][\w-]*(?![\w/])`, "i");

/**
 * A command line in bare prose (no backticks), round 7: a run verb before a command word ("Run pip install -r x", "by
 * running docker system prune"), or a command word with a flag after it ("chmod +x setup", "kubectl delete pod -n x").
 * Words that are also plain English (make, open, find, kill, head...) count only in a command shape ("make clean",
 * "open -a", "kill -9"), so "the run make progress" or "two runs open PRs" stay.
 */
const PROSE_COMMAND_NAMES = String.raw`(?:git|gh|npm|npx|pnpm|yarn|tsc|vitest|claude|sed|awk|grep|rg|rm|rmdir|mv|cp|mkdir|chmod|chown|pkill|killall|lsof|jq|curl|wget|ssh|scp|rsync|tar|unzip|sqlite3|python3?|pip3?|brew|docker|kubectl|launchctl|codesign|xcodebuild|xcrun|sudo|bash|zsh)`;
const PROSE_AMBIGUOUS_COMMAND = String.raw`(?:make\s+(?:clean|install|build|test|all)\b|open\s+-|find\s+[.~/]|kill\s+-|ls\s+-|cat\s+[.~/]|echo\s+\$|export\s+[A-Z_]+=|source\s+[.~/])`;
const PROSE_INSTRUCTION = new RegExp(
  `${SPAN_INSTRUCTION_VERB}\\s+(?:(?:the|this|a)\\s+)?(?:${PROSE_COMMAND_NAMES}\\s+\\S|${PROSE_AMBIGUOUS_COMMAND})`,
  "i",
);
const PROSE_FLAGGED = new RegExp(`(?:^|[\\s("'])(?:${PROSE_COMMAND_NAMES}(?:\\s+[\\w./:-]+){0,3}?\\s+[-+][\\w-]|${PROSE_AMBIGUOUS_COMMAND})`);

/** Whether one bare prose token (punctuation trimmed) is an internal. Pure. */
export function proseInternal(token: string): boolean {
  const t = token.replace(/^[("'*[]+|[)"'.,;:!?*\]]+$/g, "");
  if (t === "") return false;
  if (/^\/[a-z][\w-]*:[\w-]+/.test(t)) return true; // a plugin slash command
  if (/^--?[a-z][\w-]*$/.test(t) && t.startsWith("--")) return true; // a command flag
  if (/\.sh$/.test(t)) return true; // a shell script
  if (/\.(?:py|js|ts)$/.test(t) && t.includes("/")) return true; // a script with a folder
  if (/^(?:\/[^\s/]+\/|~\/)/.test(t)) return true; // an absolute or home path
  if (PROSE_TOOL.test(t) || PROSE_HELPER.test(t)) return true;
  return HOOK_NAMES.test(t);
}

/** `text`'s sentences, each with its trailing space. A list line is one sentence per sentence inside it. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.!?:])\s+(?=[A-Z*(\d"'])/);
}

/** A relative path with a folder and a file extension in bare prose; the group is its file name. Not inside a URL. */
const PROSE_RELATIVE_PATH = /(?<![\w/:.~-])(?:[\w.-]+\/)+([\w-][\w.-]*\.[a-z][a-z0-9]{0,4})(?![\w/])/g;

/** A code span's inside, a relative path cut to its file name. */
function baseOf(inner: string): string {
  return inner.indexOf("/", 1) > 0 ? (inner.split("/").pop() as string) : inner;
}

/** One sentence in owner words, or `null` when it names an internal. */
function ownerSentence(sentence: string): string | null {
  const spans = [...sentence.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] as string);
  if (spans.some(isInternal) || COMMAND_INSTRUCTION.test(sentence) || SPAN_INSTRUCTION.test(sentence)) return null;
  const prose = sentence.replace(/`[^`\n]*`/g, " ");
  if (PROSE_COMMAND.test(prose) || PROSE_INSTRUCTION.test(prose) || PROSE_FLAGGED.test(prose) || HOOK_NAMES.test(prose) || prose.split(/\s+/).some(proseInternal)) return null;
  // A relative path in a code span or in bare prose ("edit kernel/src/config.yaml") is cut to its file name, so the
  // owner reads which file without a path to open (review of #522); a URL is left whole.
  return sentence
    .split(/(`[^`\n]+`)/)
    .map((part) => (part.startsWith("`") && part.endsWith("`") && part.length > 1 ? baseOf(part.slice(1, -1)) : part.replace(PROSE_RELATIVE_PATH, (_m, file: string) => file)))
    .join("");
}

/** `text` in owner words, and how many lines or sentences were left out. Pure. */
export interface OwnerWords {
  readonly text: string;
  readonly dropped: number;
}

/** A line that is only a command: one code span, or one bare slash command, perhaps as a list item. */
const LONE_COMMAND = /^\s*(?:(?:[-*]|\d+\.)\s+)?(?:`[^`\n]+`|\/[a-z][\w:-]*(?:\s+\S+)*)\s*[.!]?\s*$/;

/** A `Details` heading: `**Details**`, `## Details`, `Details:`. */
const DETAILS_HEADING = /^\s*(?:#{1,6}\s*|\*\*)?details(?:\*\*)?\s*:?\s*$/i;

/** `text` (an agent's message) with every internal left out (see the header). Pure. */
export function ownerWords(text: string): OwnerWords {
  let dropped = 0;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fenced = false;
  let details = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i] as string;
    // An instruction split over two lines ("You should run this again:" then a lone `/automate` or command span) is
    // judged as one line, so neither half passes on its own.
    const next = lines[i + 1];
    if (!fenced && !details && /:\s*$/.test(line) && next !== undefined && LONE_COMMAND.test(next)) {
      line = `${line.replace(/\s+$/, "")} ${next.trim()}`;
      i += 1;
    }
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

/** D167: an environment variable's name (`LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS`): capitals with at least one underscore. */
const ENV_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
/** D167: an environment assignment (`FOO=1`). */
const ENV_ASSIGN = /\b[A-Z_][A-Z0-9_]*=\S/;
/** D167: exporting a setting or variable ("export the setting", "export the gate-config opt-out"). */
const EXPORT_STEP = /\bexport(?:s|ed|ing)?\s+(?:(?:the|a|an|that|this|your)\s+)?(?:[\w-]+\s+){0,3}?(?:settings?|variables?|env|opt-?outs?|flags?)\b/i;
/** D167: where only an engineer goes: a shell, a terminal, a command line. */
const SHELL_PLACE = /\b(?:shells?|terminals?|command[- ]lines?)\b/i;
/** D167: an environment variable named as such. */
const ENV_WORDS = /\b(?:environment variables?|env(?:ironment)? vars?)\b/i;

/** D167: what kind of engineer's step a recommendation hands the owner. */
export type OwnerStepKind = "env" | "shell" | "command";

/** One sentence's engineer's step, or `undefined`. A file path alone is not one here: the run reads the same text. */
function stepOf(sentence: string): OwnerStepKind | undefined {
  const prose = sentence.replace(/`[^`\n]*`/g, " ");
  const spans = [...sentence.matchAll(/`([^`\n]+)`/g)].map((m) => (m[1] as string).trim());
  if (ENV_NAME.test(sentence) || ENV_ASSIGN.test(sentence) || EXPORT_STEP.test(sentence) || ENV_WORDS.test(sentence) || /\benv\b/i.test(prose)) return "env";
  if (SHELL_PLACE.test(sentence) || /\bCLI\b/.test(sentence)) return "shell";
  if (spans.some(isCommandSpan) || COMMAND_INSTRUCTION.test(sentence) || SPAN_INSTRUCTION.test(sentence)) return "command";
  if (PROSE_COMMAND.test(prose) || PROSE_INSTRUCTION.test(prose) || PROSE_FLAGGED.test(prose)) return "command";
  const tokens = prose.split(/\s+/).map((t) => t.replace(/^[("'*[]+|[)"'.,;:!?*\]]+$/g, ""));
  if (tokens.some((t) => /^\/[a-z][\w-]*:[\w-]+/.test(t) || /^--[a-z][\w-]*$/.test(t) || /\.sh$/.test(t) || PROSE_HELPER.test(t))) return "command";
  return undefined;
}

/**
 * D167: the first engineer's step in `text`, a recommendation the owner reads and may send as their own reply: an
 * environment variable or exporting a setting, a shell, terminal or command line, or a command to run (a slash command
 * with a prefix or arguments, a shell command line, a script, a flag, a Loomwright helper). `undefined` when there is
 * none. The owner uses Studio, never a terminal (D137), so the kernel refuses such a recommendation rather than show it.
 * Leaning to refuse: the Manager can always say it in Studio's words. Pure.
 */
export function ownerStepIn(text: string): { readonly kind: OwnerStepKind; readonly sentence: string } | undefined {
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) return { kind: "command", sentence: line.trim() };
    for (const s of sentences(line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""))) {
      const kind = stepOf(s);
      if (kind !== undefined) return { kind, sentence: s.trim() };
    }
  }
  return undefined;
}

/**
 * D169: the plain-words bar for what a held card's advice tells the owner (its summary, each option's line, the reason
 * and a note): stricter than `ownerWords`, which only leaves internals out of a run's text. Advice is written for the
 * owner alone, so it may name none of them, and it may not name a file, a test or requirement id, a phase number, a
 * gate code or a commit, either (live, card 276: "Phase 4.5", "pin row 14 (AC13) is green on its own mutant",
 * "hooks.json"). Each rule is mechanical; a model can always say the same thing in plain words. Pure.
 */
const PLAIN_RULES: readonly { readonly re: RegExp; readonly what: string }[] = [
  { re: /`/, what: "a code span" },
  { re: /\b[\w-]+\.(?:jsonl?|sh|bash|zsh|ts|tsx|js|jsx|mjs|cjs|md|mdx|ya?ml|py|rb|go|rs|toml|txt|lock|env|cfg|ini|sql|db|plist|xml|html|css|log)\b/i, what: "a file name" },
  { re: /(?:^|[\s(])(?:~|\.{1,2})?\/[\w.-]+\//, what: "a path" },
  { re: /\bphase\s+\d/i, what: "a phase number" },
  { re: /\b(?:AC|TC|REQ|US|FR|NFR)[-\s]?\d+\b/, what: "a test or requirement id" },
  { re: /\brow\s+\d+\b/i, what: "a test row" },
  { re: /\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/, what: "a gate code" },
  { re: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/, what: "a setting or tool name" },
  { re: /(?<![0-9A-Za-z#])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![0-9A-Za-z])/, what: "a commit id" },
  { re: /(?:^|\s)--?[a-z][\w-]*/, what: "a command flag" },
  { re: /\b(?:mutants?|mutation|regex(?:es)?|stdin|stdout|stderr|worktrees?|rebased?|frontmatter|payloads?|schemas?|hooks?)\b/i, what: "a technical word" },
];

/** Why `text` is not in plain words for the owner (the rule and the words that broke it), or `undefined`. Pure. */
export function plainWordsProblem(text: string): string | undefined {
  const w = ownerWords(text);
  if (w.dropped > 0) return "it names a command, script, tool or path";
  for (const r of PLAIN_RULES) {
    const m = r.re.exec(text);
    if (m !== null) return `it names ${r.what} ("${m[0].trim()}")`;
  }
  return undefined;
}

/** `text`'s sentences (a sentence ends at . ! or ? before a space and a capital, digit or quote). Pure. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .filter((s) => s.trim() !== "");
}
