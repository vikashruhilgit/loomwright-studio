// Fails when a tracked text file was checked out with a carriage return at its line ends: bash can't run such a script.
import { execFileSync } from "node:child_process";

const bad = execFileSync("git", ["ls-files", "--eol"], { encoding: "utf8", maxBuffer: 1 << 26 })
  .split("\n")
  .filter((line) => /\bw\/(crlf|mixed)\b/.test(line))
  .map((line) => line.split("\t")[1]);

if (bad.length > 0) {
  console.error(`${bad.length} file(s) have Windows line endings:\n${bad.slice(0, 20).join("\n")}`);
  process.exit(1);
}
console.log("Every text file has LF line endings.");
