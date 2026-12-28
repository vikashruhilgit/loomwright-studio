// Probe 27 (D243): which letters and signs the Mac's own voices speak, and which they drop without a word.
// `say` writes each sentence to a file; nothing is played and no microphone is used. A sign is "dropped" when the sentence
// with it lasts as long as the one without it. Usage: node probes/p27-spoken-signs.mjs Daniel Karen Samantha
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "p27-"));
const seconds = (voice, text) => {
  writeFileSync(join(dir, "t.txt"), text);
  execFileSync("say", ["-v", voice, "-o", join(dir, "t.wav"), "--data-format=LEI16@22050", "-f", join(dir, "t.txt")]);
  return statSync(join(dir, "t.wav")).size / 44_100;
};
const range = ([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i));
/** The accented letters `SPOKEN` in kernel/src/approvals/voice.ts lets through. */
const LETTERS = [[0xc0, 0xd6], [0xd8, 0xf6], [0xf8, 0x113], [0x116, 0x12b], [0x12e, 0x131], [0x134, 0x13e], [0x141, 0x148], [0x14a, 0x14d], [0x150, 0x17e]].flatMap(range);
const PAIRS = [
  ...LETTERS.map((c) => [c, "pay five now", `pay ${c} five now`]),
  ...[..."&%+=@€$£₹•–—…[]()-/"].map((c) => [`${c} before a number`, "pay 5 now", `pay ${c}5 now`]),
  ["/ between numbers", "pay 5 6 now", "pay 5/6 now"],
  ["/ between words", "send him her", "send him/her"],
  ["*", "pay five now", "pay * five now"],
  ["#", "pay five now", "pay # five now"],
  ["_", "pay five now", "pay _ five now"],
  ["a hidden character", "pay five now", "pay \u200b five now"],
  ["a letter past U+017E", "pay five now", "pay \u0180 five now"],
  ["Chinese", "pay five now", "pay \u4f60\u597d five now"],
];
try {
  for (const voice of process.argv.slice(2)) {
    const known = new Map();
    const of = (text) => known.get(text) ?? known.set(text, seconds(voice, text)).get(text);
    const dropped = PAIRS.filter(([, without, with_]) => of(with_) - of(without) < 0.02).map(([name]) => name);
    console.log(`${voice}: ${LETTERS.length} letters and ${PAIRS.length - LETTERS.length} signs; dropped: ${dropped.join(", ") || "none"}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
