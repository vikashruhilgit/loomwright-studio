// The wallet's locked files, on a throwaway folder and with made-up logins. No test asks for a finger. The Swift parts need
// a Mac and `npm run test:wallet`, which builds them first: the stand-in answers in the owner's place, and the other one
// goes to the real chip without a finger, which must refuse.
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWalletHelper, walletProgram } from "./helper";
import type { WalletRefusal } from "./helper";

/** What the next starts give instead of a program. Not a `vi.fn`, which would hold on to every program it gave. */
const starts = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: (...given: Parameters<typeof real.spawn>) => starts.shift()?.() ?? real.spawn(...given) };
});

const cache = join(__dirname, "../../node_modules/.cache");
const LOGIN = { item: "login-1", site: "https://shop.test" };
const SAVED = { item: "signed-in" };
const SECRET = Buffer.from(JSON.stringify({ username: "made-up-name", password: "made-up-pässword" }));

let dir = "";
let folder = "";
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "studio-wallet-")));
  folder = join(dir, "wallet");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what Studio does with any helper", () => {
  /** A helper that answers `line`, or nothing at all. */
  const saying = (line: string | undefined): string => {
    const program = join(dir, "helper");
    writeFileSync(program, `#!/bin/sh\nread -r call\n${line === undefined ? "read -r more" : `echo '${line}'`}\n`);
    chmodSync(program, 0o755);
    return program;
  };
  it("is told where the program is", () => {
    expect(walletProgram(true, "/r", "/a")).toBe(join("/r", "wallet", "wright-wallet"));
    expect(walletProgram(false, "/r", "/a")).toBe(join("/a", "dist-wallet", "wright-wallet"));
  });
  it("has no wallet where there is no helper", async () => {
    const wallet = createWalletHelper({ program: join(dir, "none"), folder });
    expect(await wallet.state()).toEqual({ ready: false, why: "unavailable", items: [] });
    expect(await wallet.open([SAVED])).toEqual({ ok: false, why: "unavailable" });
  });
  it.skipIf(process.platform === "win32")("takes no answer it doesn't know", async () => {
    for (const line of ["", "not json", "null", '{"ok":true}', '{"ok":true,"secrets":["YQ==","YQ=="]}', '{"ok":false,"why":"made-up"}']) {
      expect(await createWalletHelper({ program: saying(line), folder }).open([SAVED])).toEqual({ ok: false, why: "failed" });
    }
  });
  it.skipIf(process.platform === "win32")("takes back the question that runs and the one that waits when it locks, ends the helper, and works again after", async () => {
    const program = join(dir, "helper");
    const pid = join(dir, "pid");
    writeFileSync(program, `#!/bin/sh\necho $$ > '${pid}'\nread -r call\nread -r more\n`);
    chmodSync(program, 0o755);
    const wallet = createWalletHelper({ program, folder });
    const calls = [wallet.open([SAVED]), wallet.open([LOGIN])];
    await vi.waitFor(() => expect(readFileSync(pid, "utf8")).toMatch(/\d\n/), 4_000);
    const running = Number(readFileSync(pid, "utf8"));
    expect(process.kill(running, 0)).toBe(true);
    wallet.lock();
    expect(await Promise.all(calls)).toEqual([{ ok: false, why: "cancelled" }, { ok: false, why: "cancelled" }]);
    await vi.waitFor(() => expect(() => process.kill(running, 0)).toThrow());
    saying('{"ok":true,"secrets":["YQ=="]}');
    expect(await wallet.open([SAVED])).toEqual({ ok: true, secrets: [Buffer.from("a")] });
  });
  it.skipIf(process.platform === "win32")("finishes what it writes or removes when it locks", async () => {
    const wallet = createWalletHelper({ program: saying('{"ok":true}'), folder });
    const calls = [wallet.seal(SAVED, SECRET), wallet.remove("a"), wallet.wipe()];
    wallet.lock();
    expect(await Promise.all(calls)).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
  });
  it.skipIf(process.platform === "win32")("says so when the program is damaged, and works again once it is whole", async () => {
    const program = saying('{"ok":true}');
    const wallet = createWalletHelper({ program, folder });
    writeFileSync(program, Buffer.from("cffaedfe07000001030000000200000000000000000000000000000000000000", "hex"));
    expect(await wallet.wipe()).toEqual({ ok: false, why: "failed" });
    saying('{"ok":true}');
    expect(await wallet.wipe()).toEqual({ ok: true });
  });
  it.skipIf(process.platform === "win32")("takes back a call with a signal of its own by that alone", async () => {
    const wallet = createWalletHelper({ program: saying(undefined), folder });
    const mine = new AbortController();
    const call = wallet.open([LOGIN], mine.signal);
    let answered = false;
    void call.then(() => (answered = true));
    wallet.lock();
    await new Promise((done) => setTimeout(done, 100));
    expect(answered).toBe(false);
    mine.abort();
    expect(await call).toEqual({ ok: false, why: "cancelled" });
    // Signing out of everything doesn't wait behind anybody's question.
    const other = wallet.open([LOGIN], new AbortController().signal);
    wallet.lock(true);
    expect(await other).toEqual({ ok: false, why: "cancelled" });
  });
  it.skipIf(process.platform === "win32")("works again after a start that gave no pipes, or failed", async () => {
    const wallet = createWalletHelper({ program: saying('{"ok":true}'), folder });
    const bare = new EventEmitter();
    starts.push(() => (setImmediate(() => bare.emit("error", new Error("EMFILE"))), bare), () => ({ stdin: {}, stdout: {} }));
    expect(await wallet.wipe()).toEqual({ ok: false, why: "failed" });
    await expect(wallet.wipe()).rejects.toThrow();
    expect(await wallet.wipe()).toEqual({ ok: true });
  });
  it.skipIf(process.platform === "win32")("keeps nothing of an answer until the next call", async () => {
    const wallet = createWalletHelper({ program: saying('{"ok":true,"secrets":["YQ=="]}'), folder });
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    // What the helper said, as it was read. Text can't be watched, so the object that holds it is.
    let said: WeakRef<object> | undefined;
    const parse = JSON.parse;
    JSON.parse = (text: string) => {
      const value = parse(text) as object;
      said = new WeakRef(value);
      return value;
    };
    try {
      expect((await wallet.open([SAVED])).ok).toBe(true);
    } finally {
      JSON.parse = parse;
    }
    // Not `expect` on the object itself: its failure would hold on to it.
    let held = true;
    for (let tries = 0; held && tries < 20; tries += 1) {
      await new Promise((done) => setTimeout(done, 20));
      gc();
      held = said?.deref() !== undefined;
    }
    expect(held).toBe(false);
    expect(said).toBeDefined();
  });
  it.skipIf(process.platform === "win32")("gives each secret memory of its own", async () => {
    const answer = await createWalletHelper({ program: saying('{"ok":true,"secrets":["YQ=="]}'), folder }).open([SAVED]);
    expect(answer.ok && answer.secrets[0]?.buffer.byteLength).toBe(1);
  });
});

describe.runIf(process.env.WALLET_TESTS === "1")("the Mac's helper, with a stand-in for the finger", () => {
  const program = join(cache, "wallet-stand-in");
  const wallet = (answer = "yes") => createWalletHelper({ program, folder, env: { STAND_IN_ANSWER: answer } });
  const file = (item: string): string => join(folder, `${item}.locked`);

  it("is ready before anything was ever saved, and makes no folder for the question", async () => {
    expect(await wallet().state()).toEqual({ ready: true, items: [] });
    expect(existsSync(folder)).toBe(false);
  });
  it("gives back what was locked away, and only that", async () => {
    expect(await wallet().seal(LOGIN, SECRET)).toEqual({ ok: true });
    expect(await wallet().seal(SAVED, Buffer.alloc(0))).toEqual({ ok: true });
    expect(await wallet().state()).toEqual({ ready: true, items: ["login-1", "signed-in"] });
    expect(await wallet().open([LOGIN, SAVED])).toEqual({ ok: true, secrets: [SECRET, Buffer.alloc(0)] });
    const big = Buffer.alloc(3 << 20, 7);
    await wallet().seal(SAVED, big);
    const opened = await wallet().open([SAVED]);
    expect(opened.ok && opened.secrets[0]?.equals(big)).toBe(true);
  });
  it("shows nothing in the file, not even how long the secret is", async () => {
    await wallet().seal(LOGIN, SECRET);
    const text = readFileSync(file("login-1"), "utf8");
    const raw = Buffer.concat(Object.values(JSON.parse(text) as Record<string, unknown>).map((v) => Buffer.from(String(v), "base64"))).toString("latin1");
    for (const word of ["shop.test", "made-up", "username"]) expect(text + raw).not.toContain(word);
    expect(statSync(file("login-1")).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });
  it("is always the same size, whatever is in it, up to the next step", async () => {
    // Several of each: what is encrypted is random, so a size that depends on it shows as soon as there are a few.
    const sizes = new Set<number>();
    for (const secret of [SECRET, Buffer.from("x"), Buffer.alloc(1_000, 7)]) {
      for (let i = 0; i < 5; i += 1) {
        await wallet().seal(LOGIN, secret);
        sizes.add(statSync(file("login-1")).size);
      }
    }
    expect([...sizes]).toHaveLength(1);
    await wallet().seal(LOGIN, Buffer.alloc(1_021, 7));
    expect(statSync(file("login-1")).size).toBeGreaterThan(Math.max(...sizes) + 1_000);
  });
  it("still opens a file from before, with a backslash in front of every slash", async () => {
    await wallet().seal(LOGIN, SECRET);
    const text = readFileSync(file("login-1"), "utf8");
    expect(text).toContain("/");
    expect(text).not.toContain("\\");
    writeFileSync(file("login-1"), text.replaceAll("/", "\\/"));
    expect(await wallet().open([LOGIN])).toEqual({ ok: true, secrets: [SECRET] });
  });
  it("doesn't open for another site, under another name, or once changed", async () => {
    await wallet().seal(LOGIN, SECRET);
    await wallet().seal(SAVED, SECRET);
    const refused = { ok: false, why: "refused" };
    expect(await wallet().open([{ ...LOGIN, site: "https://shop.test.evil.test" }])).toEqual(refused);
    expect(await wallet().open([{ item: "login-1" }])).toEqual(refused);
    copyFileSync(file("login-1"), file("login-2"));
    expect(await wallet().open([{ ...LOGIN, item: "login-2" }])).toEqual(refused);
    const sealed = JSON.parse(readFileSync(file("login-1"), "utf8")) as { box: string };
    const box = Buffer.from(sealed.box, "base64");
    box[10] = (box[10] ?? 0) ^ 1;
    writeFileSync(file("login-1"), JSON.stringify({ ...sealed, box: box.toString("base64") }));
    expect(await wallet().open([LOGIN])).toEqual(refused);
    // One that doesn't open, and none is given.
    expect(await wallet().open([SAVED, LOGIN])).toEqual(refused);
  });
  it("opens nothing without a yes", async () => {
    await wallet().seal(LOGIN, SECRET);
    for (const why of ["cancelled", "not_recognised", "locked_out"] satisfies WalletRefusal[]) expect(await wallet(why).open([LOGIN])).toEqual({ ok: false, why });
    expect(await wallet("unavailable").state()).toEqual({ ready: false, why: "unavailable", items: ["login-1"] });
  });
  it("names the site it opens in the question, and asks once", async () => {
    await wallet().seal(LOGIN, SECRET);
    await wallet().seal(SAVED, SECRET);
    /** The question goes to the error output, which Studio itself never reads. The input is closed late, as Studio does. */
    const asked = (items: object[]): string => {
      const call = JSON.stringify({ call: "open", folder, items });
      return spawnSync("/bin/sh", ["-c", `(printf '%s\\n' "$1"; sleep 1) | "$0"`, program, call], { encoding: "utf8", env: { STAND_IN_ANSWER: "yes" } }).stderr;
    };
    expect(asked([LOGIN])).toBe("asked: sign in to shop.test\n");
    expect(asked([SAVED])).toBe("asked: unlock your saved sign-ins\n");
    expect(asked([SAVED, LOGIN])).toBe("asked: sign in to shop.test and unlock your saved sign-ins\n");
    expect(asked([{ item: "nothing-there" }])).toBe("");
  });
  it("takes no odd name or site, and no second login", async () => {
    const bad = { ok: false, why: "bad_request" };
    for (const item of ["", "../x", "a/b", "A", "a.locked", "-a", "a\nb", "a".repeat(65)]) expect(await wallet().seal({ item }, SECRET)).toEqual(bad);
    for (const site of ["", "shop.test", "http://shop.test", "https://shop.test/", "https://a@shop.test", "https://Shop.test", "https://shоp.test", "https://shop.test and more", "https://shop.test\n"]) {
      expect(await wallet().seal({ item: "a", site }, SECRET)).toEqual(bad);
    }
    expect(await wallet().open([LOGIN, { item: "login-2", site: "https://other.test" }])).toEqual(bad);
    expect(await wallet().open([])).toEqual(bad);
    expect(await wallet().seal(SAVED, Buffer.alloc((4 << 20) + 1))).toEqual(bad);
    expect(existsSync(folder)).toBe(false);
  });
  it("follows no link out of its folder", async () => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, folder);
    writeFileSync(join(outside, "theirs.locked"), "x");
    for (const answer of [await wallet().seal(LOGIN, SECRET), await wallet().wipe(), await wallet().remove("theirs")]) expect(answer).toEqual({ ok: false, why: "failed" });
    expect(readdirSync(outside)).toEqual(["theirs.locked"]);
    unlinkSync(join(outside, "theirs.locked"));
    unlinkSync(folder);
    await wallet().seal(LOGIN, SECRET);
    copyFileSync(file("login-1"), join(outside, "copy"));
    rmSync(file("login-1"));
    symlinkSync(join(outside, "copy"), file("login-1"));
    expect(await wallet().open([LOGIN])).toEqual({ ok: false, why: "refused" });
    await wallet().seal(LOGIN, Buffer.from("new"));
    expect(statSync(file("login-1")).isFile() && readdirSync(outside)).toEqual(["copy"]);
  });
  it("removes one, and everything, without asking", async () => {
    for (const item of [LOGIN, SAVED]) await wallet().seal(item, SECRET);
    expect(await wallet("cancelled").remove("login-1")).toEqual({ ok: true });
    expect(await wallet().remove("login-1")).toEqual({ ok: true });
    expect(await wallet().open([LOGIN])).toEqual({ ok: false, why: "missing" });
    writeFileSync(join(folder, "x.locked.new"), "x");
    writeFileSync(join(folder, "something-else"), "x");
    expect(await wallet("cancelled").wipe()).toEqual({ ok: true });
    expect(readdirSync(folder)).toEqual(["something-else"]);
    expect(await wallet().state()).toEqual({ ready: true, items: [] });
  });
  it("leaves no half-written copy of an item behind", async () => {
    await wallet().seal(LOGIN, SECRET);
    copyFileSync(file("login-1"), `${file("login-1")}.new`);
    expect(await wallet().remove("login-1")).toEqual({ ok: true });
    expect(readdirSync(folder)).toEqual([]);
    writeFileSync(`${file("login-1")}.new`, "cut off");
    expect(await wallet().seal(LOGIN, SECRET)).toEqual({ ok: true });
    expect(readdirSync(folder)).toEqual(["login-1.locked"]);
  });
  it("removes all it can, and says so when something stays or the folder can't be read", async () => {
    for (const item of ["a", "b", "y", "z"]) await wallet().seal({ item }, SECRET);
    mkdirSync(file("m"));
    writeFileSync(file("odd\nname"), "x");
    const failed = { ok: false, why: "failed" };
    expect(await wallet().state()).toEqual({ ready: true, items: ["a", "b", "m", "y", "z"] });
    expect(await wallet().wipe()).toEqual(failed);
    expect(readdirSync(folder)).toEqual(["m.locked"]);
    chmodSync(folder, 0);
    expect(await wallet().wipe()).toEqual(failed);
    expect(await wallet().state()).toEqual({ ready: false, why: "failed", items: [] });
    chmodSync(folder, 0o700);
  });
  it("ends its question when Studio locks", async () => {
    await wallet().seal(LOGIN, SECRET);
    const waiting = wallet("wait");
    const call = waiting.open([LOGIN]);
    await new Promise((done) => setTimeout(done, 500));
    waiting.lock();
    expect(await call).toEqual({ ok: false, why: "cancelled" });
  });
  it("ends when Studio is gone, with the question still open", async () => {
    await wallet().seal(LOGIN, SECRET);
    const call = `${JSON.stringify({ call: "open", folder, items: [LOGIN] })}\n`;
    const ended = spawnSync(program, [], { input: call, env: { STAND_IN_ANSWER: "wait" }, timeout: 5_000 });
    expect([ended.status, ended.stdout.toString()]).toEqual([1, ""]);
  });
});

describe.runIf(process.env.WALLET_TESTS === "1")("the real chip", () => {
  it("locks without asking, and refuses to open without a finger", async ({ skip }) => {
    const program = join(cache, "wallet-no-question");
    const wallet = createWalletHelper({ program, folder });
    // GitHub's Macs may have no chip or finger to try. One that says it has must do both.
    const state = await wallet.state();
    // Nothing was ever saved here, and that is no failure.
    expect(state.items).toEqual([]);
    expect(state).not.toMatchObject({ why: "failed" });
    if (!state.ready && state.why === "unavailable") skip("this Mac says that no finger can open anything");
    expect(await wallet.seal(LOGIN, SECRET)).toEqual({ ok: true });
    expect(await wallet.open([LOGIN])).toEqual({ ok: false, why: "refused" });
    const call = JSON.stringify({ call: "open", folder, items: [LOGIN] });
    const said = spawnSync("/bin/sh", ["-c", `(printf '%s\\n' "$1"; sleep 1) | "$0"`, program, call], { encoding: "utf8" });
    // The chip's own words for "a finger is needed", not some other failure.
    expect(said.stderr).toContain("-1004");
    // The only way in is a finger: with the Mac's password allowed it would read ((2)|(1)).
    expect(said.stderr).toContain("MechanismTree=(1)");
    // And only the fingers of today: the rule holds their fingerprint, `pbioh`, which it wouldn't for any finger.
    expect(said.stderr).toMatch(/rule: .*pbioh/);
  });
});
