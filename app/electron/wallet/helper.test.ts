// The wallet's locked files, on a throwaway folder and with made-up logins. No test asks for a finger. The Swift parts need
// a Mac and `npm run test:wallet`, which builds them first: the stand-in answers in the owner's place, and the other one
// goes to the real chip without a finger, which must refuse.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWalletHelper, walletProgram } from "./helper";
import type { WalletRefusal } from "./helper";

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
  it.skipIf(process.platform === "win32")("takes back what runs and what waits when it locks, and works again after", async () => {
    const wallet = createWalletHelper({ program: saying(undefined), folder });
    const calls = [wallet.open([SAVED]), wallet.open([LOGIN])];
    await new Promise((done) => setTimeout(done, 200));
    wallet.lock();
    expect(await Promise.all(calls)).toEqual([{ ok: false, why: "cancelled" }, { ok: false, why: "cancelled" }]);
    saying('{"ok":true,"secrets":["YQ=="]}');
    expect(await wallet.open([SAVED])).toEqual({ ok: true, secrets: [Buffer.from("a")] });
  });
});

describe.runIf(process.env.WALLET_TESTS === "1")("the Mac's helper, with a stand-in for the finger", () => {
  const program = join(cache, "wallet-stand-in");
  const wallet = (answer = "yes") => createWalletHelper({ program, folder, env: { STAND_IN_ANSWER: answer } });
  const file = (item: string): string => join(folder, `${item}.locked`);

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
    const size = statSync(file("login-1")).size;
    await wallet().seal(LOGIN, Buffer.from("x"));
    expect(Math.abs(statSync(file("login-1")).size - size)).toBeLessThan(20);
    expect(statSync(file("login-1")).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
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
    expect((await wallet().seal(LOGIN, SECRET)).ok).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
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
    writeFileSync(join(folder, "x.locked.half-written"), "x");
    writeFileSync(join(folder, "something-else"), "x");
    expect(await wallet("cancelled").wipe()).toEqual({ ok: true });
    expect(readdirSync(folder)).toEqual(["something-else"]);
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
    // A virtual Mac may have no such chip. One that has it must refuse.
    if (!(await wallet.seal(LOGIN, SECRET)).ok) skip("this Mac has no Secure Enclave to try");
    expect(await wallet.open([LOGIN])).toEqual({ ok: false, why: "refused" });
    const call = JSON.stringify({ call: "open", folder, items: [LOGIN] });
    const said = spawnSync("/bin/sh", ["-c", `(printf '%s\\n' "$1"; sleep 1) | "$0"`, program, call], { encoding: "utf8" });
    // The chip's own words for "a finger is needed", not some other failure.
    expect(said.stderr).toContain("-1004");
  });
});
