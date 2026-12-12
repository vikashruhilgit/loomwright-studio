// The two pipelines a Loomwright run session may run (D84, 2026-12-12, run automate-2026-12-09-005520). Every other
// pipe stays `bash_shell_metacharacter` (`decideToolUse`, `policy.ts`).
//
// 1. A read-only pipe (`readOnlyPipeline`): `grep -n x <file> | head`, `cat <file> | wc -l`, or an admitted script's
//    output into a reader (`bash <lanes script> lane-status … --json | jq …`). Each stage is a command the run policy
//    already admits on its own, and every stage after the first only reads its input, so the pipe can do nothing its
//    first stage could not do alone. Coordinators issued `grep … | head` in every round (events 112173, 112360) and lost a turn to each
//    refusal. Telling them to use Read and Grep instead did not stick: the run prompt's script note already says "no |",
//    and they piped anyway.
// 2. The parallel coordinator's lane answer on Loomwright 18.17.0 (`laneAnswerStdinCall`), whose `lane-answer` reads
//    the answer from stdin only: exactly `echo '<one JSON object>' | bash <admitted lanes script> lane-answer …`
//    (event 112425's shape). Loomwright's long-term form is `lane-answer … --answer <label>` / `--answers-file <path>`,
//    which needs no pipe and no admission here. This shape can be dropped once Studio's oldest supported Loomwright
//    carries those flags.
//
// Pure: no I/O. The session gate still confines each stage (`runGateView`) and the rail still reads each stage
// (`classifyToolCall`).
import { parseBashCommand, scanShellWords } from "./shell-words.js";

/**
 * A program that may start a read-only pipe: a reader (each reads files or a directory listing, writes nothing, runs
 * nothing), or `bash`, which the run policy admits alone only as an admitted Loomwright script call (or `bash -n
 * <file>`), so `bash <lane script> lane-status … --json | jq …` reads that call's output and adds nothing to it.
 */
const FIRST_READERS: ReadonlySet<string> = new Set(["grep", "cat", "ls", "head", "tail", "wc", "jq", "bash"]);
/**
 * A reader that may take a pipe's output. Each one writes no file, whatever its options. `sort -o` and a second `uniq`
 * operand write one, so neither is listed. `tee`, `xargs`, `sed` and `awk` are left out for the same reason.
 */
const LATER_READERS: ReadonlySet<string> = new Set(["grep", "head", "tail", "wc", "jq"]);

/** The most stages a pipe may have (the noise seen live had two). */
const MAX_STAGES = 4;

/**
 * The stages of `command` when it is a plain pipeline: two or more commands joined by single unquoted `|`, each of
 * which parses to plain words (`parseBashCommand`). Any other unquoted metacharacter (`;`, `&`, `||`, `|&`, a redirect,
 * `$`, a backtick, a parenthesis), a line break, a `$` or backtick in double quotes, an escaped metacharacter or an
 * empty stage gives `undefined`. Pure.
 */
export function pipelineStages(command: string): string[] | undefined {
  const pipes: number[] = [];
  let other = false;
  const scan = scanShellWords(command, (c, quoting, i) => {
    if (c === "\n" || c === "\r") other = true;
    else if (quoting === "escaped") {
      if (/[;&|<>()$`]/.test(c)) other = true;
    } else if (quoting === "double") {
      if (c === "$" || c === "`") other = true;
    } else if (quoting === "unquoted") {
      if (c === "|") pipes.push(i);
      else if (/[;&<>()$`]/.test(c)) other = true;
    }
  });
  if (other || scan.open !== "none" || pipes.length === 0 || pipes.length >= MAX_STAGES) return undefined;
  const stages: string[] = [];
  let start = 0;
  for (const at of [...pipes, command.length]) {
    const stage = command.slice(start, at).trim();
    if (stage === "" || parseBashCommand(stage).kind !== "words") return undefined;
    stages.push(stage);
    start = at + 1;
  }
  return stages;
}

/** The program word of a stage that parses to words, else `undefined`. */
function programOf(stage: string): string | undefined {
  const parsed = parseBashCommand(stage);
  return parsed.kind === "words" ? parsed.words[0] : undefined;
}

/**
 * Whether `stages` (from `pipelineStages`) form a read-only pipe: its first stage is a `FIRST_READERS` program and
 * every later stage a `LATER_READERS` one, each named by its bare word (no path, so no other file stands in for it).
 * The caller still decides each stage as a command on its own. Pure.
 */
export function readOnlyPipeline(stages: readonly string[]): boolean {
  return stages.every((stage, i) => {
    const program = programOf(stage);
    return program !== undefined && (i === 0 ? FIRST_READERS : LATER_READERS).has(program);
  });
}

/** `echo '<text>'`, the text one single-quoted literal (bash and zsh pass it as written). */
const ECHO_LITERAL = /^echo '([^']*)'$/;

/**
 * The lane-answer call of `stages` when they are exactly `echo '<json>' | <call>`: two stages, the first `echo` with
 * one single-quoted literal that is a JSON object whose `answers` is an object, and no backslash in it (zsh's `echo`
 * reads escapes; bash's builtin does not, so the shells could pass different bytes). `undefined` otherwise. The caller
 * decides the call as the coordinator's admitted script call and checks that it asks for `lane-answer`. Pure.
 */
export function laneAnswerStdinCall(stages: readonly string[]): string | undefined {
  if (stages.length !== 2) return undefined;
  const echo = ECHO_LITERAL.exec(stages[0] as string);
  const text = echo?.[1];
  if (text === undefined || text.includes("\\")) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const answers = (value as Record<string, unknown>).answers;
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return undefined;
  return stages[1];
}

/** The Loomwright scripts whose first argument `lane-answer` answers a lane (`automate-helpers.sh` forwards it). */
export const LANE_ANSWER_SCRIPTS: ReadonlySet<string> = new Set(["automate-lanes.sh", "automate-helpers.sh"]);

/**
 * Whether `call`'s words are `bash <path> lane-answer <lane dir> <id> …` with `<path>` one of `admitted` whose file
 * name is in `LANE_ANSWER_SCRIPTS`, and without `--deliver-pending` (that form takes no answer), `--answer` or
 * `--answers-file` (a second answer source). Pure.
 */
export function asksLaneAnswer(call: string, admitted: readonly string[]): boolean {
  const parsed = parseBashCommand(call);
  if (parsed.kind !== "words") return false;
  const [program, path, sub] = parsed.words;
  if (program !== "bash" || path === undefined || !admitted.includes(path)) return false;
  if (!LANE_ANSWER_SCRIPTS.has(path.slice(path.lastIndexOf("/") + 1)) || sub !== "lane-answer") return false;
  return !parsed.words.some((w) => w === "--deliver-pending" || w === "--answer" || w === "--answers-file" || w.startsWith("--answer=") || w.startsWith("--answers-file="));
}
