// D317: the first approval of the setup, the same step for a project added later, and the list of approvals. Loomwright is
// played by a small stand-in that keeps its contract: what it reads, what was approved, and a fingerprint of the whole.
// Everything lives in a throwaway home; no real setup is read and no real approved list is written.
import { recordSetupApproval } from "../src/approvals/setup-state.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventForSession } from "../src/approvals/setup-state.js";
import { isSetupReviewAsk, setupReviewPart } from "../src/console/setup-review.js";
import type { ContributedRouteRequest, ContributedRouteResponse, RouteCaller } from "../src/features/contribution.js";
import { approvePlaces, approvedSetupView, openPlace, turnOffSetup } from "../src/loomwright/setup-first.js";
import type { ApprovedSetupView } from "../src/loomwright/setup-first.js";
import { APPROVED_SETUP_FILE, MACHINE_REVIEW_DIR, listsTurnOff, registerSetupReviews, setupReviewsOf } from "../src/loomwright/setup-review.js";
import type { ReviewRunner } from "../src/loomwright/setup-review.js";
import { Store } from "../src/store/store.js";

const SECRET = "SECRET-LINE-123";
const NAME = "PRIVATE-NAME.md";

let tmp: string;
let home: string;
let store: Store;
let now: number;
let saved: { workspace_id: number; path: string }[];
/** What each folder holds, `shared` for the part every project loads; and what was approved, or null while nothing was. */
let files: Record<string, Record<string, string>>;
let approved: Record<string, Record<string, string>> | null;
let calls: string[];
/** Called before each call of Loomwright. */
let before: (call: string) => void;
let refuse: Record<string, string>;
let cannot: Set<string>;
/** How the stand-in answers `revoke`: `revoked`, `no answer`, or why it refuses. */
let revoke: string;
let offers: boolean;
let unregister: () => void;

const sha = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const scopeOf = (part: string): string => (part === "shared" ? "user:claude" : part.startsWith("git:") ? "repo:acme/harbor" : `repo:acme/x@checkout-${sha(part).slice(0, 16)}`);
/** Folders that are copies of one repository: Loomwright keeps one approval of their tracked files. */
let copies: Set<string>;
/** Parts that equal the merged branch: approved with the rest and never listed. */
let unlisted: Set<string>;

/** Loomwright's `review` and `approve`, over `files` and `approved`. */
const loomwright: ReviewRunner = async (_script, args) => {
  const verb = args[0] as string;
  if (verb === "revoke") {
    const call = args.join(" ");
    before(call);
    calls.push(call);
    if (revoke === "revoked") {
      approved = null;
      rmSync(join(home, APPROVED_SETUP_FILE), { force: true });
    }
    if (revoke === "no answer") return { problem: "timeout" };
    return { code: revoke === "revoked" ? 0 : 1, stdout: JSON.stringify({ schema_version: 1, status: revoke === "revoked" ? "revoked" : "refused", why: revoke === "revoked" ? null : revoke, moved_to: null, revoked_at: null, approved_at: null, projects: 2 }) };
  }
  const path = args[args.indexOf("--project") + 1] as string;
  const place = saved.some((s) => s.path === path) ? path : "shared";
  const call = `${verb} ${place === "shared" ? place : saved.find((s) => s.path === path)?.workspace_id}`;
  before(call);
  calls.push(call);
  const parts = place === "shared" ? ["shared"] : ["shared", place, ...(copies.has(place) ? [`git:${place}`] : [])];
  const kept = (p: string): string => (p.startsWith("git:") ? "git" : p);
  const id = sha([path, parts.map((p) => files[p])]);
  if (verb === "approve") {
    const say = (doc: Record<string, unknown>, code: number) => ({ code, stdout: JSON.stringify({ schema_version: 1, review_id: id, cannot_approve: [], ...doc }) });
    if (refuse[call] === "no answer") return { problem: "timeout" };
    if (refuse[call] !== undefined) return say({ status: "refused", why: refuse[call] }, 1);
    if (args[args.indexOf("--expect") + 1] !== id) return say({ status: "refused", why: "review_moved" }, 1);
    approved = { ...approved, ...Object.fromEntries(parts.map((p) => [kept(p), { ...files[p] }])) };
    writeFileSync(join(home, APPROVED_SETUP_FILE), "{}");
    return say({ status: "approved" }, 0);
  }
  if (refuse[call] !== undefined) return { problem: "timeout" };
  const changes = parts.filter((p) => !unlisted.has(p)).flatMap((p) =>
    Object.entries(files[p] ?? {}).flatMap(([name, text]) => {
      const was = approved?.[kept(p)]?.[name];
      if (was === text) return [];
      const lines = approved === null ? null : [{ text, masked: [] }];
      return [{ kind: "instruction", scope: scopeOf(p), name, label: name, change: was === undefined ? "new" : "changed", refuses_run: true, cannot_approve: cannot.has(name) ? "mcp_entry_unpinned" : null, source: null, entry: "file", not_shown: approved === null ? "first_approval" : null, added: lines, removed: null, lines_added: 1, lines_removed: 0, lines_omitted: approved === null ? 1 : 0 }];
    }),
  );
  const left = changes.filter((c) => c.cannot_approve !== null).length;
  return {
    code: 0,
    stdout: JSON.stringify({ schema_version: 1, status: changes.length > 0 ? "changes" : "none", review_id: id, can_approve: changes.length > left, lines: "shown", project: path, repo_key: copies.has(place) ? "acme/harbor" : null, approved_file: approved === null ? "absent" : "present", changes, counts: { changes: changes.length, cannot_approve: left, first_approval: 0, via_git: place === "shared" ? 0 : 4 }, unreadable: [] }),
  };
};

const register = (platform: NodeJS.Platform = "darwin"): (() => void) =>
  registerSetupReviews({ store, now: () => new Date(now), installOf: () => join(tmp, "loomwright"), projects: () => saved, run: loomwright, baseEnv: { HOME: home, PATH: "/usr/bin" }, platform, turnsOff: () => offers });
const save = (id: number, name: string): string => {
  const path = join(tmp, name);
  mkdirSync(path, { recursive: true });
  saved = [...saved, { workspace_id: id, path }];
  return path;
};

const deps = () => ({ store, now: () => new Date(now) });
const view = (): ApprovedSetupView => approvedSetupView(store, setupReviewsOf(store)!);
const open = async (id: number | null): Promise<string> => {
  const r = await openPlace(deps(), id);
  if (!r.ok) throw new Error(r.error);
  return r.review.review_id as string;
};
/** The owner's look at everything, then their one press on what they saw. */
async function look(ids: readonly number[] = saved.map((s) => s.workspace_id)): Promise<{ workspace_id: number | null; review_id: string }[]> {
  const shown: { workspace_id: number | null; review_id: string }[] = [];
  for (const id of [null, ...ids]) shown.push({ workspace_id: id, review_id: await open(id) });
  return shown;
}
async function press(places: { workspace_id: number | null; review_id: string }[]): Promise<Record<string, string>> {
  now += 60_000;
  const p = approvePlaces(deps(), places);
  if (!p.ok) throw new Error(p.error);
  await p.done;
  return Object.fromEntries(view().press!.places.map((x) => [String(x.workspace_id), x.why === null ? x.outcome : `${x.outcome} ${x.why}`]));
}

let one: string;
let two: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-d317-")));
  home = join(tmp, "home");
  mkdirSync(join(home, dirname(APPROVED_SETUP_FILE)), { recursive: true });
  mkdirSync(join(tmp, "loomwright", "scripts"), { recursive: true });
  writeFileSync(join(tmp, "loomwright", "scripts", "config-integrity.sh"), "");
  store = new Store({ dataDir: join(tmp, "data") });
  now = Date.parse("2026-12-31T09:00:00.000Z");
  saved = [];
  one = save(1, "harbor-app");
  two = save(2, "tide-tables");
  files = { shared: { "CLAUDE.md": "be kind" }, [one]: { [NAME]: SECRET }, [two]: { "notes.md": "x" } };
  approved = null;
  calls = [];
  before = () => undefined;
  refuse = {};
  revoke = "revoked";
  offers = true;
  cannot = new Set();
  copies = new Set();
  unlisted = new Set();
  unregister = register();
});
afterEach(() => {
  unregister();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("before the owner's press", () => {
  it("names a removed project whose folder is still there, and no saved one or missing folder", () => {
    const old = join(tmp, "old-shop");
    mkdirSync(join(old, ".git"), { recursive: true });
    const add = store.prepare("INSERT INTO removed_workspaces (id, path, added_at, last_used_at, removed_at) VALUES (?, ?, 'x', 'x', 'x')");
    add.run(91, old);
    add.run(92, join(tmp, "gone"));
    add.run(93, saved[0]!.path);
    expect(view().unsaved).toEqual(["old-shop"]);
  });

  it("is off, and reads, approves and writes nothing by itself", () => {
    expect(view()).toMatchObject({ available: true, on: false, press: null, approvals: [], projects: [{ workspace_id: 1, project: "harbor-app", covered_at: null }, { workspace_id: 2, covered_at: null }] });
    expect(calls).toEqual([]);
  });

  it("a look reads this computer first, then each project without what this computer already showed; still nothing is approved", async () => {
    expect(await openPlace(deps(), 1)).toEqual({ ok: false, error: "shared_first" });
    expect(await openPlace(deps(), null)).toMatchObject({ ok: true, project: null, shared: 0, review: { changes: [{ name: "CLAUDE.md" }] } });
    expect(await openPlace(deps(), 1)).toMatchObject({ ok: true, project: "harbor-app", shared: 1, review: { changes: [{ name: NAME }], counts: { via_git: 4 } }, lines: [{}] });
    expect(await openPlace(deps(), 9)).toEqual({ ok: false, error: "no_such_project" });
    expect(calls).toEqual(["review shared", "review 1"]);
    expect(view().on).toBe(false);
    expect(existsSync(join(home, APPROVED_SETUP_FILE))).toBe(false);
  });
});

describe("the owner's one press", () => {
  it("approves the shared part, then each project, and says what it covered", async () => {
    expect(await press(await look())).toEqual({ null: "recorded", 1: "recorded", 2: "recorded" });
    expect(calls.slice(3)).toEqual(["approve shared", "review 1", "approve 1", "review 2", "approve 2"]);
    expect(approved).toEqual(files);
    expect(view()).toMatchObject({ on: true, approvals: [{ how: "first", version: null, places: [{ workspace_id: null, project: null, changes: 1 }, { workspace_id: 1, project: "harbor-app", changes: 1 }, { workspace_id: 2, project: "tide-tables", changes: 1 }] }] });
    expect(view().projects.every((p) => p.covered_at !== null)).toBe(true);
  });

  it("only what was last shown: not opened, another fingerprint, a project alone, one twice, or shown before another look", async () => {
    const shown = await look();
    const bad = [shown.slice(1), [shown[0]!, { workspace_id: 1, review_id: "f".repeat(64) }], [...shown, shown[1]!], [shown[0]!, { workspace_id: 9, review_id: "f".repeat(64) }]];
    for (const b of bad) expect(approvePlaces(deps(), b), JSON.stringify(b)).toEqual({ ok: false, error: "not_shown" });
    await open(null);
    expect(approvePlaces(deps(), shown)).toEqual({ ok: false, error: "not_shown" });
    expect(calls.filter((c) => c.startsWith("approve"))).toEqual([]);
  });

  it("the shared part moved: nothing at all is approved", async () => {
    const shown = await look();
    files.shared!["CLAUDE.md"] = "be unkind";
    expect(await press(shown)).toEqual({ null: "moved review_moved", 1: "not_tried", 2: "not_tried" });
    expect(approved).toBeNull();
    expect(view()).toMatchObject({ on: false, approvals: [] });
  });

  it("one project moved: that one is not approved, the others are, and it still waits", async () => {
    const shown = await look();
    files[one]![NAME] = "other";
    expect(await press(shown)).toEqual({ null: "recorded", 1: "moved", 2: "recorded" });
    expect(approved?.[one]).toBeUndefined();
    expect(view()).toMatchObject({ on: true, projects: [{ workspace_id: 1, covered_at: null }, { workspace_id: 2, covered_at: expect.any(String) as string }] });
  });

  it("a project never brings along a shared change that was not on the screen, also when it was there while that project was read", async () => {
    // A first approval gives no lines, so the project's own read can't show that the shared part was another one then.
    before = (call) => void (files.shared!["CLAUDE.md"] = call.endsWith(" 1") ? "be unkind" : "be kind");
    const shown = await look();
    expect(await press(shown)).toEqual({ null: "recorded", 1: "moved", 2: "recorded" });
    expect(approved).toMatchObject({ shared: { "CLAUDE.md": "be kind" } });
    expect(approved?.[one]).toBeUndefined();
  });

  it("two copies of one repository that differ: the first is approved, the other left out with the reason, and the first stays approved", async () => {
    copies = new Set([one, two]);
    files[`git:${one}`] = { "CLAUDE.md": "one" };
    files[`git:${two}`] = { "CLAUDE.md": "two" };
    expect(await press(await look())).toEqual({ null: "recorded", 1: "recorded", 2: "refused same_repo" });
    expect(approved?.git).toEqual({ "CLAUDE.md": "one" });
    expect(view().projects).toMatchObject([{ covered_at: expect.any(String) as string }, { covered_at: null }]);
    files[`git:${two}`] = { "CLAUDE.md": "one" };
    expect(await press(await look([2]))).toEqual({ null: "matches", 2: "recorded" });
  });

  it("another copy approved later takes the first one's yes back, until a look shows that it still matches", async () => {
    copies = new Set([one, two]);
    files[`git:${one}`] = { "CLAUDE.md": "one" };
    files[`git:${two}`] = { "CLAUDE.md": "two" };
    await press(await look([1]));
    expect(await press(await look([2]))).toEqual({ null: "matches", 2: "recorded" });
    expect(view().projects).toMatchObject([{ covered_at: null }, { covered_at: expect.any(String) as string }]);
    files[`git:${one}`] = { "CLAUDE.md": "two" };
    await look([1]);
    expect(view().projects.every((p) => p.covered_at !== null)).toBe(true);
    recordSetupApproval(store, { press: "card:9", how: "card", workspace_id: 1, project: "harbor-app", lane: "L1", changes: 1, version: null, repo: "acme/harbor" }, new Date(now + 1));
    expect(view().projects.every((p) => p.covered_at === null)).toBe(true);
    expect(JSON.stringify(store.prepare("SELECT payload_json FROM events").all())).not.toContain("acme/harbor");
  });

  it("a copy replaced by files that the other one's review doesn't list is found by one more read", async () => {
    copies = new Set([one, two]);
    files[`git:${one}`] = { "CLAUDE.md": "edited" };
    files[`git:${two}`] = { "CLAUDE.md": "as merged" };
    unlisted = new Set([`git:${two}`]);
    expect(await press(await look())).toEqual({ null: "recorded", 1: "refused same_repo", 2: "recorded" });
    expect(view().projects).toMatchObject([{ covered_at: null }, { covered_at: expect.any(String) as string }]);
  });

  it("an approval without an answer also ends what was known of another copy", async () => {
    copies = new Set([one, two]);
    files[`git:${one}`] = { "CLAUDE.md": "one" };
    files[`git:${two}`] = { "CLAUDE.md": "two" };
    await press(await look([1]));
    refuse["approve 2"] = "no answer";
    expect(await press(await look([2]))).toEqual({ null: "matches", 2: "unknown" });
    expect(view().projects.every((p) => p.covered_at === null)).toBe(true);
  });

  it("a later look that finds nothing left to approve ends what the last press said of that place", async () => {
    refuse["approve 1"] = "busy";
    expect(await press(await look())).toMatchObject({ 1: "refused busy" });
    approved = { ...approved, [one]: { ...files[one] } };
    await look([1]);
    expect(view().press?.places[1]).toMatchObject({ workspace_id: 1, outcome: "matches", why: null });
  });

  it("two copies with the same tracked files are both covered by one press", async () => {
    copies = new Set([one, two]);
    files[`git:${one}`] = { "CLAUDE.md": "same" };
    files[`git:${two}`] = { "CLAUDE.md": "same" };
    expect(await press(await look())).toEqual({ null: "recorded", 1: "recorded", 2: "recorded" });
    expect(view().projects.every((p) => p.covered_at !== null)).toBe(true);
  });

  it("nothing left to approve when its turn comes is no approval, unless it is exactly what was pressed for", async () => {
    const shown = await look();
    files[one] = {};
    before = (call) => void (call === "review 2" && (approved = { ...approved, [two]: { ...files[two] } }));
    expect(await press(shown)).toEqual({ null: "recorded", 1: "matches", 2: "recorded" });
    expect(view().approvals[0]?.places.map((p) => p.workspace_id)).toEqual([null, 2]);
  });

  it("a card that Loomwright recorded in part covers no project, and the list says so", async () => {
    files[two] = {};
    await press(await look([1]));
    recordSetupApproval(store, { press: "card:7", how: "card", workspace_id: 2, project: "tide-tables", lane: null, changes: 1, version: null, partly: true }, new Date(now + 1));
    expect(view()).toMatchObject({ projects: [{}, { covered_at: null }], approvals: [{ how: "card", places: [{ partly: true }] }, { how: "first" }] });
  });

  it("something that can't be approved as it is, or can't be read, is never sent", async () => {
    cannot.add(NAME);
    refuse["review 2"] = "timeout";
    const shared = await open(null);
    const mine = await open(1);
    expect(await openPlace(deps(), 2)).toMatchObject({ ok: true, review: { state: "unreadable", review_id: null } });
    expect(approvePlaces(deps(), [{ workspace_id: null, review_id: shared }, { workspace_id: 1, review_id: mine }])).toEqual({ ok: false, error: "not_shown" });
    expect(await press([{ workspace_id: null, review_id: shared }])).toEqual({ null: "recorded" });
    cannot = new Set(["CLAUDE.md"]);
    approved = null;
    const whole = await open(null);
    expect(approvePlaces(deps(), [{ workspace_id: null, review_id: whole }])).toEqual({ ok: false, error: "not_shown" });
  });

  it("Loomwright refuses, or gives no answer: said for that place, and never counted as approved unless a read proves it", async () => {
    refuse["approve shared"] = "not_studio";
    expect(await press(await look())).toEqual({ null: "refused not_studio", 1: "not_tried", 2: "not_tried" });
    refuse = { "approve 1": "no answer" };
    expect(await press(await look())).toEqual({ null: "recorded", 1: "unknown", 2: "recorded" });
    expect(view().projects[0]).toMatchObject({ covered_at: null });
    // This time it was recorded, and only the answer got lost.
    before = (call) => void (call === "approve 1" && (approved = { ...approved, [one]: { ...files[one] } }));
    expect(await press(await look())).toMatchObject({ 1: "recorded" });
  });

  it("goes on in the kernel, one at a time, and answers no look meanwhile", async () => {
    const shown = await look();
    const p = approvePlaces(deps(), shown);
    expect(approvePlaces(deps(), shown)).toEqual({ ok: false, error: "busy" });
    expect(await openPlace(deps(), null)).toEqual({ ok: false, error: "busy" });
    expect(view().press).toMatchObject({ finished_at: null, places: [{ outcome: "waiting" }, { outcome: "waiting" }, { outcome: "waiting" }] });
    if (p.ok) await p.done;
    expect(view().press?.finished_at).not.toBeNull();
    expect(approvePlaces(deps(), shown)).toEqual({ ok: false, error: "not_shown" });
  });

  it("keeps no file name and no line, in the database or any file", async () => {
    await press(await look());
    store.close();
    for (const f of readdirSync(store.dataDir, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const text = readFileSync(join(f.parentPath, f.name));
      expect(text.includes(SECRET) || text.includes(NAME), f.name).toBe(false);
    }
  });
});

describe("a project added later", () => {
  beforeEach(async () => {
    await press(await look());
    calls = [];
  });

  it("is offered the same step, for it alone, and the shared part isn't approved twice", async () => {
    const three = save(3, "night-ferry");
    files[three] = { "CLAUDE.md": "new" };
    expect(view()).toMatchObject({ on: true, projects: [{}, {}, { workspace_id: 3, covered_at: null }] });
    expect(await press(await look([3]))).toEqual({ null: "matches", 3: "recorded" });
    expect(calls).toEqual(["review shared", "review 3", "review shared", "review 3", "approve 3"]);
    expect(view()).toMatchObject({ approvals: [{ how: "projects", places: [{ workspace_id: 3, changes: 1 }] }, { how: "first" }] });
  });

  it("one with nothing to approve needs no press", async () => {
    save(3, "empty");
    await look([3]);
    expect(view()).toMatchObject({ approvals: [{ how: "first" }] });
    expect(view().approvals).toHaveLength(1);
  });

  it("a shared change that waits is shown first and approved with it, never silently", async () => {
    files[save(3, "night-ferry")] = { a: "1" };
    files.shared!["CLAUDE.md"] = "be brief";
    expect(await openPlace(deps(), null)).toMatchObject({ review: { changes: [{ name: "CLAUDE.md", change: "changed" }] } });
    expect(await press(await look([3]))).toEqual({ null: "recorded", 3: "recorded" });
    expect(view().approvals[0]).toMatchObject({ places: [{ workspace_id: null, changes: 1 }, { workspace_id: 3 }] });
  });
});

async function ask(method: "GET" | "POST", what: "" | "open" | "approve" | "turn-off", body?: unknown, client: RouteCaller["client"] | undefined = "app"): Promise<ContributedRouteResponse> {
  const route = setupReviewPart.routes.find((r) => r.method === method && r.path === `/loomwright/approved-setup${what === "" ? "" : `/${what}`}`)!;
  return route.handler({ store, now: () => new Date(now), body, params: {}, query: {}, ...(client === undefined ? {} : { caller: { client } }) } as unknown as ContributedRouteRequest);
}

describe("only the owner in the app", () => {
  it("a session, the command line and an unnamed caller are refused everywhere, before anything runs", async () => {
    for (const what of ["open", "approve", "turn-off"] as const) expect(isSetupReviewAsk("POST", `/loomwright/approved-setup/${what}`)).toBe(true);
    for (const client of ["session", "cli", "other"] as const) {
      for (const [m, w] of [["GET", ""], ["POST", "open"], ["POST", "approve"], ["POST", "turn-off"]] as const) {
        const caller = client === "other" ? ({} as never) : client;
        expect(await ask(m, w, { workspace_id: null }, caller), `${client} ${w}`).toMatchObject({ status: 403, body: { error: "session_refused" } });
      }
    }
    expect(calls).toEqual([]);
  });

  it("takes exactly its own body", async () => {
    for (const body of [undefined, {}, { workspace_id: "1" }, { workspace_id: -1 }, { workspace_id: 1, path: "/etc" }]) expect(await ask("POST", "open", body)).toMatchObject({ status: 400 });
    const id = "a".repeat(64);
    for (const body of [undefined, { places: [] }, { places: [{ workspace_id: 1 }] }, { places: [{ workspace_id: null, review_id: id, project: "/etc" }] }, { places: [null] }]) expect(await ask("POST", "approve", body)).toMatchObject({ status: 400 });
    expect(await ask("POST", "approve", { places: [{ workspace_id: null, review_id: id }] })).toMatchObject({ status: 409, body: { error: "not_shown" } });
  });

  it("an approval's event tells a session nothing", async () => {
    await press(await look());
    const row = store.prepare<[], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE kind = 'approval_setup_recorded' LIMIT 1").get()!;
    expect(eventForSession({ kind: row.kind, payload: JSON.parse(row.payload_json) as unknown }).payload).toEqual({ approval_id: null });
  });

  it("where Loomwright takes no approval from Studio, none of it is there", async () => {
    unregister();
    unregister = register("linux");
    expect(view()).toMatchObject({ available: false });
    expect(await ask("POST", "open", { workspace_id: null })).toMatchObject({ status: 503 });
    expect(calls).toEqual([]);
  });

  it("this computer's own part is read in Studio's empty folder", () => {
    expect(setupReviewsOf(store)!.targets()[0]?.path).toBe(join(store.dataDir, MACHINE_REVIEW_DIR));
  });
});

describe("turning it off again (D334)", () => {
  const REVOKE = "revoke --confirm --owner-host studio";
  const file = (): string => join(home, APPROVED_SETUP_FILE);
  beforeEach(async () => {
    await press(await look());
    calls = [];
    now += 60_000;
  });

  it("one press, one call without a project, and nothing is covered any more", async () => {
    expect(view()).toMatchObject({ on: true, can_turn_off: true, turned_off_at: null });
    expect(await ask("POST", "turn-off")).toMatchObject({ status: 200, body: { outcome: "off", why: null, file: null, view: { on: false, turning_off: false, press: null, turned_off_at: new Date(now).toISOString() } } });
    expect(calls).toEqual([REVOKE]);
    expect(view()).toMatchObject({ projects: [{ covered_at: null }, { covered_at: null }], approvals: [{ how: "off", version: null, places: [] }, { how: "first" }] });
    // Once off, it asks Loomwright nothing.
    expect(await ask("POST", "turn-off", {})).toMatchObject({ status: 200, body: { outcome: "off" } });
    expect(calls).toEqual([REVOKE]);
    expect(view().approvals).toHaveLength(2);
  });

  it("turning it on again shows the whole setup as new, and is a first approval", async () => {
    await turnOffSetup(deps());
    expect(await openPlace(deps(), null)).toMatchObject({ review: { changes: [{ name: "CLAUDE.md", change: "new" }] } });
    expect(await press(await look())).toEqual({ null: "recorded", 1: "recorded", 2: "recorded" });
    expect(view()).toMatchObject({ on: true, turned_off_at: null, approvals: [{ how: "first" }, { how: "off" }, { how: "first" }] });
    expect(view().projects.every((p) => p.covered_at !== null)).toBe(true);
  });

  it("what was approved before it was turned off counts for nothing when it is turned on outside Studio", async () => {
    await turnOffSetup(deps());
    writeFileSync(file(), "{}");
    expect(view()).toMatchObject({ on: true, projects: [{ covered_at: null }, { covered_at: null }] });
  });

  it.each(["busy", "approved_file_unreadable", "not_studio", "move_failed"])("a refusal leaves it on and says why: %s", async (why) => {
    revoke = why;
    expect(await turnOffSetup(deps())).toEqual({ ok: true, outcome: "on", why, file: why === "approved_file_unreadable" ? file() : null });
    expect(view()).toMatchObject({ on: true, turning_off: false, approvals: [{ how: "first" }] });
    expect(view().projects.every((p) => p.covered_at !== null)).toBe(true);
  });

  it("without an answer the approved file decides, and a word Studio doesn't know is a failure", async () => {
    revoke = "no answer";
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "on", why: null });
    revoke = "something new";
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "on", why: "failed" });
    revoke = "no answer";
    before = () => rmSync(file(), { force: true });
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "off" });
    expect(view().approvals[0]).toMatchObject({ how: "off" });
  });

  it("a link in the approved file's place is not taken for off", async () => {
    rmSync(file());
    symlinkSync(join(tmp, "nowhere"), file());
    revoke = "approved_file_not_regular";
    expect(view().on).toBe(true);
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "on", file: file() });
  });

  it("an older Loomwright isn't asked", async () => {
    offers = false;
    expect(view().can_turn_off).toBe(false);
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "on", why: "not_offered" });
    expect(calls).toEqual([]);
  });

  it("only the exact call, for the owner's press alone, counts as offered", () => {
    const action = { name: "config-revoke", script: "scripts/config-integrity.sh", args: REVOKE.split(" "), owner_tap_only: true as const };
    expect(listsTurnOff([action])).toBe(true);
    const { owner_tap_only: _flag, ...open } = action;
    for (const a of [open, { ...action, name: "revoke" }, { ...action, script: "scripts/other.sh" }, { ...action, args: [...action.args, "--force"] }]) expect(listsTurnOff([a])).toBe(false);
  });

  it("not while an approval is being recorded, and no look or press begins meanwhile", async () => {
    files[one] = { a: "2" };
    const shown = await look([1]);
    const p = approvePlaces(deps(), shown);
    expect(await turnOffSetup(deps())).toEqual({ ok: false, error: "busy" });
    if (p.ok) await p.done;
    const approval = setupReviewsOf(store)!.approve({ workspace_id: 1, path: one }, "f".repeat(64));
    expect(await turnOffSetup(deps())).toEqual({ ok: false, error: "busy" });
    await approval;
    const again = await look([1]);
    const off = turnOffSetup(deps());
    expect(view().turning_off).toBe(true);
    expect(await turnOffSetup(deps())).toEqual({ ok: false, error: "turning_off" });
    expect(await openPlace(deps(), null)).toEqual({ ok: false, error: "turning_off" });
    expect(approvePlaces(deps(), again)).toEqual({ ok: false, error: "turning_off" });
    expect(await off).toMatchObject({ outcome: "off" });
    expect(approvePlaces(deps(), again)).toEqual({ ok: false, error: "not_shown" });
  });

  it("an approval that waited for its turn behind it turns nothing on again", async () => {
    const off = turnOffSetup(deps());
    const late = setupReviewsOf(store)!.approve({ workspace_id: 1, path: one }, "f".repeat(64));
    expect(await off).toMatchObject({ outcome: "off" });
    expect(await late).toEqual({ outcome: "refused", why: "turned_off" });
    expect(calls).toEqual([REVOKE]);
    expect(existsSync(file())).toBe(false);
  });

  it("takes no body, and its event tells a session nothing", async () => {
    for (const body of [{ workspace_id: 1 }, [], "x"]) expect(await ask("POST", "turn-off", body)).toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
    await turnOffSetup(deps());
    const row = store.prepare<[], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE kind = 'approval_setup_off'").get()!;
    expect(eventForSession({ kind: row.kind, payload: JSON.parse(row.payload_json) as unknown }).payload).toEqual({ approval_id: null });
  });
});
