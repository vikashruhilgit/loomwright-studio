// An agent's skills (D52): methods the owner approved, each saved as
// `memory/<agent>/skills/<name>.md` by the kernel on the owner's "Allow once"
// of a `kernel_skill_propose` (`./skill-propose.ts`). This module only reads:
// the skill name grammar, the folder's path and the listing the Studio guide
// shows (`GuideInput.skills`, `./guide.ts`). No skill ships, and no template,
// seed or migration writes a `skills/` folder (invariant 1).
//
// The listing never follows a link: `memory/<agent>` and `skills/` are checked
// with `lstat` and must be real directories, each file is checked with
// `lstat` and opened with `O_NOFOLLOW | O_NONBLOCK`, and at most
// `MAX_SKILL_READ_BYTES` of each is read, and only the first
// `MAX_GUIDE_SKILLS` are read at all. Only a base name that matches
// `SKILL_NAME_PATTERN` is listed, so a backup (`<name>.bak-….md`) or any other
// file the owner keeps there is never in the guide. A skill's text is data the
// owner sees: only its name and one line reach the guide, the line on one
// line, its wrapper tags defused (`defuseWrapperTags`) and clipped. The whole
// text is never put in the context; the agent reads the file with `Read`.
//
// Imports only `node:*` and its siblings `./memory.ts`, `./guide.ts` (the
// listing's bounds and its one-line clip) and `./context.ts`.
// `./context.ts` imports this module too: a cycle that is safe only at call
// time, so `defuseWrapperTags` is read only inside `listSkills`, never at
// module load. The `studio` CLI loads this module through `./context.ts`.
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defuseWrapperTags } from "./context.js";
import { MAX_GUIDE_SKILLS, MAX_GUIDE_SKILL_LINE_CHARS, clipLine } from "./guide.js";
import { SKILLS_DIR, lstatOrUndefined, memoryDir } from "./memory.js";

export { SKILLS_DIR };

/** A skill name's grammar: lowercase letters and digits in words joined by single hyphens. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A skill name's most characters. */
export const MAX_SKILL_NAME_CHARS = 64;

/** The most bytes read of one skill file for its one line. */
export const MAX_SKILL_READ_BYTES = 4 * 1024;

/** One skill as the guide lists it: its name and one line. */
export interface SkillLine {
  readonly name: string;
  readonly line: string;
}

/** Whether `name` is a skill name: `SKILL_NAME_PATTERN`, 1 to `MAX_SKILL_NAME_CHARS` characters. */
export function isSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= MAX_SKILL_NAME_CHARS && SKILL_NAME_PATTERN.test(name);
}

/** `<dataDir>/memory/<agent>/skills`. */
export function skillsDir(dataDir: string, agent: string): string {
  return join(memoryDir(dataDir), agent, SKILLS_DIR);
}

/** `<agent>/skills/<name>.md`, relative to `memory/` (the `memory_updated` event's `path`, the owner routes' form). */
export function skillRelativePath(agent: string, name: string): string {
  return `${agent}/${SKILLS_DIR}/${name}.md`;
}

/** Whether `path` is a real directory (never a link); a missing or unreadable one is not. */
function isRealDirectory(path: string): boolean {
  try {
    const st = lstatOrUndefined(path);
    return st !== undefined && st.isDirectory();
  } catch {
    return false;
  }
}

/** At most `MAX_SKILL_READ_BYTES` of a regular file at `path`, never through a link; undefined when it is not one or cannot be read. */
function readHead(path: string): string | undefined {
  try {
    const st = lstatOrUndefined(path);
    if (st === undefined || !st.isFile()) return undefined;
  } catch {
    return undefined;
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const buf = Buffer.alloc(MAX_SKILL_READ_BYTES);
    let size = 0;
    while (size < buf.length) {
      const n = readSync(fd, buf, size, buf.length - size, null);
      if (n === 0) break;
      size += n;
    }
    // A cut at the bound can split a character: decoding replaces the partial tail.
    return buf.subarray(0, size).toString("utf8");
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * A skill's one line: the first markdown heading's text, else the first
 * non-empty line; on one line (every run of whitespace one space), its wrapper
 * tags defused, clipped to `MAX_GUIDE_SKILL_LINE_CHARS` (`clipLine`, after the
 * defuse, so a clip never splits a defused tag back into one). Empty when
 * there is none.
 */
export function skillLineOf(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const heading = lines.find((l) => /^\s{0,3}#{1,6}\s+\S/.test(l));
  const first = heading !== undefined ? heading.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/\s+#+\s*$/, "") : (lines.find((l) => l.trim() !== "") ?? "");
  return clipLine(defuseWrapperTags(first), MAX_GUIDE_SKILL_LINE_CHARS);
}

/**
 * `agent`'s skills, by name order: every `memory/<agent>/skills/*.md` whose
 * base name is a skill name (`isSkillName`) and that is a regular file (never
 * a link). The first `MAX_GUIDE_SKILLS` carry their one line
 * (`skillLineOf`, read from at most `MAX_SKILL_READ_BYTES`); the rest carry an
 * empty line and are only counted by the guide. A missing, linked or
 * unreadable folder lists none. Never throws, never writes.
 */
export function listSkills(dataDir: string, agent: string): readonly SkillLine[] {
  const agentDir = join(memoryDir(dataDir), agent);
  const dir = skillsDir(dataDir, agent);
  if (!isRealDirectory(agentDir) || !isRealDirectory(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md") && isSkillName(e.name.slice(0, -3)))
      .map((e) => e.name.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
  const skills: SkillLine[] = [];
  for (const name of names) {
    if (skills.length >= MAX_GUIDE_SKILLS) {
      skills.push({ name, line: "" });
      continue;
    }
    const text = readHead(join(dir, `${name}.md`));
    if (text === undefined) continue;
    skills.push({ name, line: skillLineOf(text) });
  }
  return Object.freeze(skills);
}
