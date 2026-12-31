// D324: a playbook that starts when a page changes, or when a Loomwright run ends. A temp store, a page made up in the
// test, run files in a temp folder. No network, no session, no model.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { queuePageRun } from "../src/loomwright/project-crew.js";
import { ownerWroteAddress, previewPoll } from "../src/playbooks/dry-run-poll.js";
import { itemPromptBlock, runItemOf } from "../src/playbooks/items.js";
import { createPlaybook, enablePlaybook } from "../src/playbooks/store.js";
import { questionPayload } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { firePollTriggers, parsePollSpec } from "../src/triggers/poll.js";
import type { PollFireOutcome } from "../src/triggers/poll.js";
import { getTrigger, removeTriggerAsOwner, setTriggerEnabled } from "../src/triggers/store.js";
import type { TriggerView } from "../src/triggers/store.js";
import { MAX_FAILED, MAX_PUT_OFF } from "../src/triggers/watch.js";
import type { PageMarks, PageRead } from "../src/web/page-read.js";
import { events } from "./budget-helpers.js";

let tmp: string;
let store: Store;
let clock: Date;
let page: PageRead;
let looks: number;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-watch-")));
  store = new Store({ dataDir: join(tmp, "data") });
  clock = new Date("2026-12-31T08:00:00.000Z");
  looks = 0;
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const marks: PageMarks = { place: "shop.test/tickets", password: false, robots: false, closed: true };
const says = (...lines: string[]): PageRead => ({ ok: true, lines, marks });
const shows = (lines: string[], more: Partial<PageMarks> = {}): PageRead => ({ ok: true, lines, marks: { ...marks, ...more } });
/** A long page, so that a change of it isn't most of it. */
const LONG = Array.from({ length: 40 }, (_, i) => `Row ${String.fromCharCode(97 + (i % 26))} of the spring programme`);
const readPage = async (): Promise<PageRead> => {
  looks += 1;
  return page;
};

function make(spec: object, name = "Watcher"): { playbook: number; trigger: number } {
  const change = createPlaybook(store, { agent: "wright", name, intent: "Tell me.", trigger: { kind: "poll", spec: JSON.stringify(spec) } }, clock);
  store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(change.playbook.id);
  return { playbook: change.playbook.id, trigger: change.trigger?.id as number };
}
/** Go to the trigger's next look and fire what is due. */
async function look(trigger: number): Promise<PollFireOutcome | undefined> {
  const next = getTrigger(store, trigger)?.next_fire_at as string;
  if (Date.parse(next) > clock.getTime()) clock = new Date(next);
  return (await firePollTriggers(store, undefined, clock, undefined, { readPage })).find((o) => o.trigger_id === trigger);
}
const minutesToNext = (trigger: number): number => (Date.parse(getTrigger(store, trigger)?.next_fire_at as string) - clock.getTime()) / 60_000;
const queued = (): { item: Record<string, unknown>; playbook: number }[] =>
  store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE kind = 'message' AND json_extract(payload_json, '$.item') IS NOT NULL ORDER BY id").pluck().all().map((p) => JSON.parse(p) as never);
const notices = (): { title: string; body: string }[] => store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications ORDER BY id").all();
const watch = (trigger: number) => getTrigger(store, trigger)?.watch;

describe("a web page changes", () => {
  const spec = { source: "web.page", filters: { page: "https://shop.test/tickets#top", ignore: ["dates"] }, interval_seconds: 3600 };

  it("the first look only keeps the page; a change counts at the second look, a quarter of an hour later, once", async () => {
    const { trigger, playbook } = make(spec);
    expect(watch(trigger)).toMatchObject({ waits: "the page https://shop.test/tickets changes", looked_at: null, failed: false });
    page = says("Tickets", "Sold out");
    expect(await look(trigger)).toMatchObject({ result: "nothing_new", items: 0 });
    page = says("Tickets", "On sale");
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(minutesToNext(trigger)).toBe(15);
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
    expect(minutesToNext(trigger)).toBe(60);
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(queued()).toHaveLength(1);
    const { item, playbook: of } = queued()[0]!;
    expect(of).toBe(playbook);
    expect(item).toMatchObject({ title: "The page changed", url: "https://shop.test/tickets", old_text: "Tickets\nSold out", text: "Tickets\nOn sale" });
    expect(watch(trigger)).toMatchObject({ failed: false, found: "Nothing that counts has changed." });
    // The page's words are data to the agent, and in no event.
    const block = itemPromptBlock(runItemOf(1, item) as never);
    expect(block.indexOf("On sale")).toBeGreaterThan(block.indexOf("<untrusted-data"));
    expect(JSON.stringify(events(store))).not.toContain("On sale");
  });

  it("only a page's look goes in the pages lane, not another source whose filter says web.page", async () => {
    make(spec);
    const issues = make({ ...spec, filters: { page: "https://other.test/" } }, "Issues");
    // Stored directly: making it needs a connected GitHub.
    const stored = { source: "github.issues", repos: ["o/r"], filters: { assignee: "web.page" }, interval_seconds: 3600 };
    store.prepare("UPDATE triggers SET spec_json = ? WHERE id = ?").run(JSON.stringify(parsePollSpec(JSON.stringify(stored))), issues.trigger);
    const at = new Date(clock.getTime() + 2 * 3_600_000);
    const inLane = async (lane: "pages" | "services") => (await firePollTriggers(store, undefined, at, undefined, { readPage }, [lane])).map((o) => o.trigger_id);
    expect(await inLane("pages")).not.toContain(issues.trigger);
    expect(looks).toBe(1);
    expect(await inLane("services")).toEqual([issues.trigger]);
  });

  it("a change that is gone again starts nothing, and a new date isn't a change", async () => {
    const { trigger } = make(spec);
    for (const lines of [["A", "Updated 30 December"], ["A", "Updated 31 December"], ["B"], ["A", "Updated today"], ["A", "Updated today"]]) {
      page = says(...lines);
      expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    }
    expect(queued()).toEqual([]);
  });

  it("a page that never reads the same is said, isn't visited more often, and starts nothing", async () => {
    const { trigger } = make(spec);
    for (let i = 0; i < 8; i += 1) {
      page = says(`Advert ${i}`);
      await look(trigger);
      if (i > 1) expect(minutesToNext(trigger)).toBe(60);
    }
    expect(watch(trigger)).toMatchObject({ failed: true, found: expect.stringContaining("reads differently at every look") });
    expect(notices()).toHaveLength(1);
    expect(queued()).toEqual([]);
  });

  it("a page that asks for a sign-in is told at once and once; a slow one after three looks; both clear", async () => {
    const { trigger } = make(spec, "Tickets");
    page = says("A");
    await look(trigger);
    page = { ok: false, problem: "needs-sign-in" };
    expect(await look(trigger)).toMatchObject({ result: "source_error" });
    await look(trigger);
    expect(notices()).toEqual([{ title: "Can't look for “Tickets”", body: expect.stringContaining("asks for a sign-in") }]);
    expect(watch(trigger)).toMatchObject({ failed: true, found: "The page asks for a sign-in. Studio signs in nowhere for this." });
    page = says("A");
    await look(trigger);
    expect(watch(trigger)).toMatchObject({ failed: false });
    page = { ok: false, problem: "no-answer" };
    for (const told of [1, 1, 2, 2]) {
      await look(trigger);
      expect(notices()).toHaveLength(told);
    }
    // What it knew before the outage is what the next look is compared with.
    page = says("B");
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
  });

  it("waits as long as the site asks", async () => {
    const { trigger } = make(spec);
    page = { ok: false, problem: "asked-to-wait", waitMs: 5 * 3_600_000 };
    await look(trigger);
    expect(minutesToNext(trigger)).toBe(300);
  });

  it("what happened while it was off starts nothing", async () => {
    const { trigger, playbook } = make(spec);
    page = says("A");
    await look(trigger);
    store.prepare("UPDATE playbooks SET status = 'disabled' WHERE id = ?").run(playbook);
    page = says("B");
    const before = looks;
    expect(await look(trigger)).toMatchObject({ result: "skipped" });
    expect(looks).toBe(before);
    store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(playbook);
    for (let i = 0; i < 3; i += 1) expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    setTriggerEnabled(store, { id: trigger, enabled: false, by: "owner" }, clock);
    page = says("C");
    clock = new Date(clock.getTime() + 60_000);
    setTriggerEnabled(store, { id: trigger, enabled: true, by: "owner" }, clock);
    for (let i = 0; i < 3; i += 1) expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
  });

  it("a start that failed is given again at the next look; one that is done isn't", async () => {
    const { trigger, playbook } = make(spec);
    for (const lines of ["A", "B", "B"]) {
      page = says(lines);
      await look(trigger);
    }
    const { item } = queued()[0]!;
    const run = (status: string) =>
      store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, started_at, item_ref, item_revision) VALUES (?, 1, 'fire', ?, ?, ?, ?)").run(playbook, status, clock.toISOString(), item.ref, item.revision);
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    run("failed");
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
    expect(queued()[1]?.item).toEqual(item);
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    run("done");
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
  });

  /** Say what became of every start so far. */
  const end = (playbook: number, status: string): void => {
    for (const { item } of queued()) store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, started_at, item_ref, item_revision) VALUES (?, 1, 'fire', ?, ?, ?, ?)").run(playbook, status, clock.toISOString(), item.ref, item.revision);
    store.prepare("UPDATE event_queue SET status = 'done'").run();
  };

  it("a change whose run keeps failing is given a few times with growing gaps, then told once; the next change starts it", async () => {
    const { trigger, playbook } = make({ ...spec, interval_seconds: 900 }, "Tickets");
    for (const line of ["A", "B", "B"]) {
      page = says(line);
      await look(trigger);
    }
    for (let i = 0; i < 96; i += 1) {
      end(playbook, "failed");
      await look(trigger);
    }
    expect(queued()).toHaveLength(MAX_FAILED);
    expect(notices().map((n) => n.title)).toEqual(["“Tickets” didn't get through"]);
    page = says("C");
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
  });

  it("a run that puts itself off is a session each time: growing gaps, a last one, and each counts for the day", async () => {
    const { trigger, playbook } = make({ ...spec, interval_seconds: 900 }, "Tickets");
    for (const line of ["A", "B", "B"]) {
      page = says(line);
      await look(trigger);
    }
    for (let i = 0; i < 90; i += 1) {
      end(playbook, "deferred");
      await look(trigger);
    }
    const day = queued().length;
    expect(day).toBeLessThanOrEqual(12);
    expect(JSON.parse(store.prepare<[], string>("SELECT starts_json FROM poll_watches").pluck().get() as string)).toHaveLength(day);
    for (let i = 0; i < 200; i += 1) {
      end(playbook, "deferred");
      await look(trigger);
    }
    expect(queued()).toHaveLength(MAX_PUT_OFF);
    expect(notices()[0]?.body).toContain("put itself off 10 times");
  });

  it("a run put off a few times and then failed once hasn't failed five times", async () => {
    const { trigger, playbook } = make({ ...spec, interval_seconds: 900 });
    for (const line of ["A", "B", "B"]) {
      page = says(line);
      await look(trigger);
    }
    for (let i = 0; i < 60; i += 1) {
      const before = queued().length;
      end(playbook, before === 5 ? "failed" : "deferred");
      await look(trigger);
      if (before === 5 && queued().length === 6) break;
    }
    expect(queued()).toHaveLength(6);
    expect(notices()).toEqual([]);
  });

  it("what is owed is still given after the playbook was turned off and on, and while the page can't be read", async () => {
    const { trigger, playbook } = make(spec);
    for (const line of ["A", "B", "B"]) {
      page = says(line);
      await look(trigger);
    }
    end(playbook, "failed");
    store.prepare("UPDATE playbooks SET status = 'disabled' WHERE id = ?").run(playbook);
    enablePlaybook(store, { id: playbook, version: 1, approvalId: 1 } as never, clock);
    page = { ok: false, problem: "needs-sign-in" };
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
    expect(watch(trigger)).toMatchObject({ failed: true });
  });

  it("another cause in the same outage is told too", async () => {
    const { trigger } = make(spec);
    page = { ok: false, problem: "refused" };
    for (let i = 0; i < 3; i += 1) await look(trigger);
    page = { ok: false, problem: "gone" };
    for (let i = 0; i < 40; i += 1) await look(trigger);
    expect(notices().map((n) => n.body)).toEqual([expect.stringContaining("refused to show"), expect.stringContaining("isn't there any more")]);
  });

  it("never starts more than the kernel's bound in a day, says so, and gives the change when there is room again", async () => {
    const { trigger } = make({ ...spec, interval_seconds: 900 });
    let n = 0;
    page = says("0");
    await look(trigger);
    const day = clock.getTime() + 24 * 3_600_000;
    while (clock.getTime() < day - 3_600_000) {
      n += 1;
      page = says(`Change ${"x".repeat(n)}`);
      await look(trigger);
      await look(trigger);
    }
    expect(queued()).toHaveLength(12);
    expect(notices()).toHaveLength(1);
    expect(watch(trigger)?.found).toContain("12 is the most Studio allows");
    page = says("On sale from today");
    for (let i = 0; i < 12; i += 1) await look(trigger);
    expect(queued().filter((q) => q.item.text === "On sale from today")).toHaveLength(1);
  });

  it("a time ahead of the clock counts for nothing, and an edit is no way past the bound", async () => {
    const { trigger, playbook } = make({ ...spec, interval_seconds: 900 });
    page = says("0");
    await look(trigger);
    const twelve = (at: number): string => JSON.stringify(Array.from({ length: 12 }, () => new Date(at).toISOString()));
    store.prepare("UPDATE poll_watches SET starts_json = ?").run(twelve(clock.getTime() + 9e9));
    page = says("1");
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
    store.prepare("UPDATE poll_watches SET starts_json = ?").run(twelve(clock.getTime()));
    store.prepare("UPDATE playbooks SET status = 'draft' WHERE id = ?").run(playbook);
    await look(trigger);
    store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(playbook);
    await look(trigger);
    page = says("2");
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "source_error" });
  });

  const OTHER = Array.from({ length: 30 }, (_, i) => `Something else ${String.fromCharCode(97 + i)} of about the same length`);
  it.each([
    ["a sign-in in its place", () => shows(OTHER, { password: true }), /asks for a sign-in/],
    ["another site", () => shows(OTHER, { place: "upkeep.test/" }), /another site/],
    ["a check for robots", () => shows(OTHER.slice(0, 10), { robots: true }), /checks for robots/],
    ["half of the page", () => shows(LONG.slice(0, 20), { closed: false }), /broke off/],
    ["almost nothing", () => says("We'll be back soon"), /being worked on/],
    ["a short upkeep page", () => says("We are working on this site. ".repeat(8)), /Most of the page's text is gone/],
  ])("%s for two hours is no change, and neither is the page when it is back", async (_what, other, why) => {
    const { trigger } = make(spec);
    page = says(...LONG);
    await look(trigger);
    page = other();
    for (let i = 0; i < 2; i += 1) {
      await look(trigger);
      expect(watch(trigger)?.found).toMatch(why);
    }
    page = says(...LONG);
    for (let i = 0; i < 3; i += 1) expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(queued()).toEqual([]);
  });

  it.each([
    ["a sign-in", () => shows(OTHER, { password: true }), 24],
    ["another site", () => shows(OTHER, { place: "upkeep.test/" }), 24],
    ["almost nothing", () => says("Closed for good"), 24],
    ["a much shorter page", () => says("We are working on this site. ".repeat(8)), 3],
  ])("%s that stays is a change in the end, once, and so is coming back from it", async (_what, other, hours) => {
    const { trigger } = make(spec);
    page = says(...LONG);
    await look(trigger);
    page = other();
    await look(trigger);
    const since = clock.getTime();
    while (queued().length === 0 && clock.getTime() < since + 30 * 3_600_000) await look(trigger);
    expect((clock.getTime() - since) / 3_600_000).toBe(hours);
    for (let i = 0; i < 3; i += 1) await look(trigger);
    expect(queued()).toHaveLength(1);
    page = says(...LONG);
    // Back from another site is another site again.
    for (let i = 0; i < 28; i += 1) await look(trigger);
    expect(queued()).toHaveLength(2);
  });

  it("in stock and out again and again: each time starts it, also when one of the two is much shorter", async () => {
    const { trigger } = make(spec);
    for (let week = 0; week < 6; week += 1) {
      page = week % 2 === 0 ? says(...OTHER) : says("Out of stock. ".repeat(20));
      for (let i = 0; i < 8; i += 1) await look(trigger);
    }
    expect(queued()).toHaveLength(5);
  });

  it("a sign-in that keeps the site's menu waits a day too", async () => {
    const { trigger } = make(spec);
    page = says(...LONG, "Tickets are sold out");
    await look(trigger);
    page = shows([...LONG, "Sign in to go on"], { password: true });
    for (let i = 0; i < 4; i += 1) await look(trigger);
    expect(watch(trigger)?.found).toContain("asks for a sign-in");
    page = says(...LONG, "Tickets are sold out");
    for (let i = 0; i < 3; i += 1) await look(trigger);
    expect(queued()).toEqual([]);
  });

  it("a longer wait holds when another odd text comes in its place", async () => {
    const { trigger } = make(spec);
    page = says(...LONG);
    await look(trigger);
    page = says("Back soon");
    for (let i = 0; i < 4; i += 1) await look(trigger);
    page = says("We are working on this site. ".repeat(8));
    for (let i = 0; i < 10; i += 1) await look(trigger);
    expect(queued()).toEqual([]);
  });

  it("a small page with a sign-in box added later still starts it; a sign-in at the first look is told", async () => {
    const box = { password: true, alone: "needs-sign-in" } as const;
    const { trigger } = make(spec);
    page = says("Tickets", "Spring", "Sold out");
    await look(trigger);
    page = shows(["Tickets", "Spring", "Sold out", "Sign in"], box);
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
    page = shows(["Tickets", "Spring", "On sale", "Sign in"], box);
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
    const other = make({ ...spec, filters: { page: "https://club.test/" } }, "Club");
    page = shows(["Sign in"], box);
    expect(await look(other.trigger)).toMatchObject({ result: "source_error" });
    expect(watch(other.trigger)?.found).toContain("little beside a sign-in");
    expect(notices().map((n) => n.title)).toEqual(["Check what “Club” watches"]);
    // It is watched as it is: it may be a small page with a box on it.
    expect(await look(other.trigger)).toMatchObject({ result: "nothing_new" });
    page = shows(["Sign in", "Open today"], box);
    await look(other.trigger);
    expect(await look(other.trigger)).toMatchObject({ result: "fired" });
  });

  it("a page owes only its newest state", async () => {
    const { trigger, playbook } = make(spec);
    for (const line of ["OPEN", "CLOSED", "CLOSED"]) {
      page = says(line);
      await look(trigger);
    }
    end(playbook, "failed");
    page = says("OPEN AGAIN");
    // The first look gives the older one again; it fails too, and the newer one takes its place.
    await look(trigger);
    end(playbook, "failed");
    await look(trigger);
    const from = queued().length;
    end(playbook, "deferred");
    for (let i = 0; i < 6; i += 1) {
      await look(trigger);
      end(playbook, "deferred");
    }
    expect(queued().length).toBeGreaterThan(from);
    expect(new Set(queued().slice(from).map((q) => q.item.text))).toEqual(new Set(["OPEN AGAIN"]));
  });

  it("what is owed for longer than three days is given no more", async () => {
    const { trigger, playbook } = make(spec);
    for (const line of ["A", "B", "B"]) {
      page = says(line);
      await look(trigger);
    }
    end(playbook, "failed");
    clock = new Date(clock.getTime() + 60 * 24 * 3_600_000);
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(watch(trigger)?.found).toContain("for three days");
    expect(queued()).toHaveLength(1);
  });

  it.each([
    ["an address that leads to the newest one", (i: number) => shows(LONG.map((l) => `${l} ${i}`), { place: `shop.test/v${i}` })],
    ["a session in the path", (i: number) => shows([...LONG, `Edition ${i}`], { place: `shop.test/tickets;s=${i}` })],
    ["a new sign-in box beside the text", (i: number) => shows([...LONG, ...Array.from({ length: i }, (_, n) => `Edition ${n}`)], { password: i > 0 })],
    ["another site with the same text", (i: number) => shows([...LONG, `Edition ${i}`], { place: `s${i}.test/tickets` })],
  ])("%s doesn't stop it: each change counts at the second look", async (_what, at) => {
    const { trigger } = make(spec);
    for (let i = 0; i < 4; i += 1) {
      page = at(i);
      await look(trigger);
      await look(trigger);
    }
    expect(queued()).toHaveLength(3);
  });

  it("a page that works every other time sends one notice a day, not one each time", async () => {
    const { trigger } = make({ ...spec, interval_seconds: 900 });
    for (let i = 0; i < 90; i += 1) {
      page = i % 2 === 0 ? says("A") : { ok: false, problem: "needs-sign-in" };
      await look(trigger);
    }
    expect(notices()).toHaveLength(1);
  });

  it("begins afresh when the playbook was turned off and on between two looks", async () => {
    const { trigger, playbook } = make(spec);
    page = says("A");
    await look(trigger);
    store.prepare("UPDATE playbooks SET status = 'disabled' WHERE id = ?").run(playbook);
    enablePlaybook(store, { id: playbook, version: 1, approvalId: 1 } as never, clock);
    page = says("B");
    for (let i = 0; i < 3; i += 1) expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
  });

  it.each(["{", "7", '{"lines":"x"}'])("what it can't read any more (%s) is dropped and said, and it goes on", async (broken) => {
    const { trigger } = make(spec);
    page = says("A");
    await look(trigger);
    store.prepare("UPDATE poll_watches SET state_json = ?, given_json = ?, starts_json = ?, told_json = ?").run(broken, broken, broken, broken);
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(watch(trigger)?.found).toContain("began afresh");
    page = says("B");
    await look(trigger);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
  });

  it("a slow page holds up no other poll", async () => {
    mkdirSync(join(tmp, "harbour"));
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/harbour', 't', 't')").run(join(tmp, "harbour"));
    make(spec);
    const runs = make({ source: "loomwright.runs", filters: { project: "harbour", ends: ["finished"] }, interval_seconds: 60 }, "Runs");
    clock = new Date(clock.getTime() + 3_600_000);
    const never = (): Promise<PageRead> => new Promise(() => undefined);
    void firePollTriggers(store, undefined, clock, undefined, { readPage: never }, ["pages"]);
    expect((await firePollTriggers(store, undefined, clock, undefined, { readPage: never }, ["services"])).map((o) => o.trigger_id)).toEqual([runs.trigger]);
  });

  it.each([
    [{ page: "http://127.0.0.1/" }, 900, /private network/],
    [{ page: "https://me:pw@shop.test/" }, 900, /name or password/],
    [{ page: "https://www.linkedin.com/feed" }, 900, /LinkedIn/],
    [{ page: "https://www.linkedin.com../feed" }, 900, /LinkedIn/],
    [{ page: `https://shop.test/?q=${"x".repeat(300)}` }, 900, /at most 300/],
    [{ page: "shop.test" }, 900, /full address/],
    [{ page: "https://shop.test/", ignore: ["adverts"] }, 900, /dates and numbers/],
    [{ page: "https://shop.test/", from: "a\nb" }, 900, /one line/],
    [{ page: "https://shop.test/", words: [] }, 900, /words/],
    [{ page: "https://shop.test/", cookie: "x" }, 900, /cookie/],
    [{ page: "https://shop.test/" }, 899, /900 second floor/],
  ])("refuses %j every %s s", (filters, interval_seconds, why) => {
    expect(() => parsePollSpec(JSON.stringify({ source: "web.page", filters, interval_seconds }))).toThrow(why);
  });

  it("a dry run shows the page as it is now and remembers nothing", async () => {
    page = says("A");
    const { playbook, trigger } = make(spec);
    const preview = (ownerWrote = true) => previewPoll({ store, github: undefined, now: clock, agent: "wright", watch: { readPage }, ownerWrote: () => ownerWrote }, { id: playbook, version: 1, dedupe_key_spec: null }, getTrigger(store, trigger) as TriggerView);
    // Before the owner's yes no address is opened that the owner didn't write.
    expect(await preview(false)).toMatchObject({ review: null, poll: { items: [], preview_incomplete: { reason: "not_looked_yet" } } });
    expect(looks).toBe(0);
    expect(await preview()).toMatchObject({ poll: { items: [{ ref: expect.stringMatching(/^page:shop\.test\//), text: "A" }] } });
    page = { ok: false, problem: "bot-check" };
    expect(JSON.stringify(await preview())).toContain("checks for robots");
    expect(store.prepare("SELECT COUNT(*) FROM poll_watches").pluck().get()).toBe(0);
  });
});

describe("whether the owner wrote an address", () => {
  const ADDRESS = "https://shop.test/tickets";
  const said = (id: number, source: string, text: string): number => {
    const session = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{}')").run().lastInsertRowid);
    store.prepare("INSERT INTO brain_messages (id, queue_id, agent, source, text, session_id) VALUES (?, ?, 'wright', ?, ?, ?)").run(id, q, source, text, session);
    return session;
  };
  it("only word for word, in the owner's own message, in a turn that answers the owner", () => {
    const report = said(1, "trigger:4", `Look at ${ADDRESS}`);
    const first = said(2, "ask", "Tell me when something changes");
    expect(ownerWroteAddress(store, "wright", first, ADDRESS)).toBe(false);
    const asks = said(3, "ask", "Watch shop.test/tickets, please.");
    const later = said(4, "ask", "Yes, try it.");
    for (const turn of [asks, later]) expect(ownerWroteAddress(store, "wright", turn, ADDRESS)).toBe(true);
    expect(ownerWroteAddress(store, "wright", later, `${ADDRESS}?note=x`)).toBe(false);
    expect(ownerWroteAddress(store, "wright", report, ADDRESS)).toBe(false);
    const wiki = said(5, "ask", "And (https://wiki.test/a_(b)), please");
    expect(ownerWroteAddress(store, "wright", wiki, "https://wiki.test/a_(b)")).toBe(false);
    expect(ownerWroteAddress(store, "wright", said(6, "ask", "I mean https://wiki.test/a_(b)"), "https://wiki.test/a_(b)")).toBe(true);
    expect(ownerWroteAddress(store, "wright", 999, ADDRESS)).toBe(false);
  });
});

describe("a Loomwright run ends", () => {
  let project: string;
  const RUN = "2026-12-31-090000-first";
  const OTHER = "2026-12-31-100000-second";
  beforeEach(() => {
    project = join(tmp, "harbour");
    mkdirSync(join(project, ".supervisor", "automate"), { recursive: true });
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/harbour', 't', 't')").run(project);
  });
  const file = (id: string, status: string, reason = "null", created = clock.toISOString()): void =>
    writeFileSync(join(project, ".supervisor", "automate", `${id}.md`), [`# Automate Run: Spring list`, `## Status: ${status}`, "## Queue", "- [ ] a.md", "## Current", "- item: a.md | status: running | pr: null | branch: null", `- pause_reason: ${reason}`, "## Progress", `- ${created} started`, ""].join("\n"));
  const runs = (ends: string[] = ["finished", "stopped", "asks"], name = "Runs") => make({ source: "loomwright.runs", filters: { project: "Harbour", ends }, interval_seconds: 60 }, name);
  /** A run session started by `playbook` (null: the owner). */
  function runSession(playbook: number | null, run_id?: string, more: object = {}): number {
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, created_at) VALUES ('wright', 'running', ?, ?)").run(project, clock.toISOString()).lastInsertRowid);
    const payload = { agent: "wright", [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout: project, repo: "o/harbour", workspace_id: 3, playbook, ...more, ...(run_id === undefined ? {} : { run_id }) } };
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
    return id;
  }
  const ask = (session: number): number => {
    const q = [{ question: "Merge now?", header: "Merge", multiSelect: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }];
    return requestApproval(store, { agent: "wright", sessionId: session, action: "AskUserQuestion", payload: questionPayload(q), source: "rail" }, clock).id;
  };

  it("keeps the project's folder, whatever name the owner used, and refuses one that isn't saved", () => {
    const { trigger } = runs(["finished"]);
    expect(getTrigger(store, trigger)?.spec).toMatchObject({ filters: { project, ends: ["finished"] } });
    expect(watch(trigger)?.waits).toBe("a Loomwright run in harbour finishes");
    expect(() => make({ source: "loomwright.runs", filters: { project: "nowhere", ends: ["finished"] }, interval_seconds: 60 })).toThrow(/no saved project has that name.*harbour/);
  });

  it("each end counts once, only as chosen, and never what ended before", async () => {
    file("2026-12-30-old", "done");
    const all = runs();
    const only = runs(["finished"], "Finished only");
    expect(await look(all.trigger)).toMatchObject({ result: "nothing_new" });
    clock = new Date(clock.getTime() + 1_000);
    file(RUN, "running");
    await look(all.trigger);
    // Both look at the same minute; `look` answers for the one it names.
    file(RUN, "paused", "awaiting_human_merge", clock.toISOString());
    expect(await look(all.trigger)).toMatchObject({ result: "fired", items: 1 });
    expect(getTrigger(store, only.trigger)?.last_result).toBe("nothing_new");
    expect(await look(all.trigger)).toMatchObject({ result: "nothing_new" });
    file(RUN, "done");
    expect(await look(all.trigger)).toMatchObject({ result: "fired" });
    expect(getTrigger(store, only.trigger)?.last_result).toBe("fired");
    expect(queued().map((q) => q.item)).toMatchObject([
      { ref: `run:3/${RUN}`, title: "A Loomwright run stopped in harbour", text: expect.stringContaining("awaiting_human_merge") },
      { title: "A Loomwright run finished in harbour" },
      { title: "A Loomwright run finished in harbour" },
    ]);
    for (const { item } of queued()) expect(runItemOf(1, item)).toBeDefined();
  });

  it("a run that began and ended between two looks counts; an old one whose file turns up doesn't", async () => {
    const { trigger } = runs();
    await look(trigger);
    clock = new Date(clock.getTime() + 1_000);
    file(RUN, "done");
    file(OTHER, "done", "null", "2026-12-30T00:00:00.000Z");
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
  });

  it("a question counts once, goes to the agent as data, and stays unanswered", async () => {
    const { trigger } = runs(["asks"]);
    await look(trigger);
    file(RUN, "running");
    const card = ask(runSession(null, RUN));
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 1 });
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(queued()[0]?.item).toMatchObject({ ref: `run:3/${RUN}`, text: expect.stringContaining("Merge now?") });
    expect(store.prepare("SELECT status FROM approvals WHERE id = ?").pluck().get(card)).toBe("pending");
  });

  it("never goes in a circle: its own runs, those of another that waits for runs, also when the owner resumed them", async () => {
    const mine = runs(undefined, "Mine");
    const other = runs(undefined, "Other");
    const cron = createPlaybook(store, { agent: "wright", name: "Nightly", intent: "x", trigger: { kind: "cron", spec: "0 2 * * *", tz: "UTC" } }, clock).playbook.id;
    await look(mine.trigger);
    clock = new Date(clock.getTime() + 1_000);
    for (const [starter, fires] of [[mine.playbook, false], [other.playbook, false], [cron, true], [null, true]] as const) {
      const id = `2026-12-31-run-${starter ?? "owner"}`;
      runSession(starter);
      file(id, "running");
      await look(mine.trigger);
      clock = new Date(clock.getTime() + 1_000);
      runSession(null, id);
      file(id, "done", "null", new Date(clock.getTime() - 1_000).toISOString());
      expect(await look(mine.trigger), String(starter)).toMatchObject({ result: fires ? "fired" : "nothing_new" });
      if (!fires) expect(watch(mine.trigger)?.found).toContain("circles");
      clock = new Date(clock.getTime() + 1_000);
    }
  });

  it("a run started from its own session through the project's start is its own too", async () => {
    const mine = runs();
    await look(mine.trigger);
    clock = new Date(clock.getTime() + 1_000);
    // The start keeps the playbook beside the page run's fields, which name none.
    const id = queuePageRun(store, 3, "wright", { repo: "o/harbour", checkout: project, workspace_id: 3, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner" }, join(project, "plan.md"), clock, {}, mine.playbook);
    const payload = JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM event_queue WHERE id = ?").pluck().get(id) as string) as Record<string, { asked_by_playbook?: number }>;
    expect(payload[AUTOMATE_RUN_KEY]?.asked_by_playbook).toBe(mine.playbook);
    runSession(null, undefined, { asked_by_playbook: mine.playbook });
    file(RUN, "running");
    await look(mine.trigger);
    file(RUN, "done");
    expect(await look(mine.trigger)).toMatchObject({ result: "nothing_new" });
    expect(watch(mine.trigger)?.found).toContain("circles");
  });

  it("a run that doesn't say when it began isn't counted, and that is said", async () => {
    const { trigger } = runs();
    await look(trigger);
    clock = new Date(clock.getTime() + 1_000);
    file(RUN, "running", "null", "no date");
    await look(trigger);
    file(RUN, "done", "null", "no date");
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(watch(trigger)?.found).toContain("can't tell who started it");
  });

  it("a run of its own and one without a beginning in the same look are both said", async () => {
    const { trigger, playbook } = runs();
    await look(trigger);
    clock = new Date(clock.getTime() + 1_000);
    runSession(playbook);
    file(RUN, "running");
    file(OTHER, "running", "null", "no date");
    await look(trigger);
    const created = clock.toISOString();
    clock = new Date(clock.getTime() + 1_000);
    file(RUN, "done", "null", created);
    file(OTHER, "done", "null", "no date");
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
    expect(watch(trigger)?.found).toMatch(/circles\. .*can't tell who started it/);
  });

  it("four long questions reach the agent up to 8,000 characters, as a page's words do", async () => {
    const { trigger } = runs(["asks"]);
    await look(trigger);
    file(RUN, "running");
    // The most one card holds: four questions of 2,000 characters.
    const q = [1, 2, 3, 4].map((n) => ({ question: `${n}${"x".repeat(1_999)}`, header: "Merge", multiSelect: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }));
    requestApproval(store, { agent: "wright", sessionId: runSession(null, RUN), action: "AskUserQuestion", payload: questionPayload(q), source: "rail" }, clock);
    expect(await look(trigger)).toMatchObject({ result: "fired" });
    const { length } = String(queued()[0]?.item.text);
    expect(length).toBeGreaterThan(7_900);
    expect(length).toBeLessThanOrEqual(8_000);
  });

  it("a stop and two questions within one look are three starts", async () => {
    const { trigger } = runs();
    await look(trigger);
    clock = new Date(clock.getTime() + 1_000);
    file(RUN, "running");
    await look(trigger);
    const session = runSession(null, RUN);
    ask(session);
    ask(session);
    file(RUN, "paused", "needs_owner");
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 3 });
    expect(queued()).toHaveLength(3);
  });

  it("more ends in one look than a day has room for: the oldest start it, the rest wait and aren't lost", async () => {
    const { trigger } = runs(["finished", "asks"]);
    await look(trigger);
    clock = new Date(clock.getTime() + 1_000);
    const ids = Array.from({ length: 58 }, (_, i) => `2026-12-31-1100${String(i).padStart(2, "0")}-many`);
    for (const id of [...ids].reverse()) file(id, "done");
    const cards = [ask(runSession(null, ids[0])), ask(runSession(null, ids[1]))];
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 50 });
    expect(queued().map((q) => q.item.ref)).toEqual(ids.slice(0, 50).map((id) => `run:3/${id}`));
    expect(watch(trigger)?.found).toContain("50 is the most Studio allows");
    expect(await look(trigger)).toMatchObject({ result: "source_error" });
    expect(notices().filter((n) => n.body.includes("50 is the most Studio allows"))).toHaveLength(1);
    clock = new Date(clock.getTime() + 25 * 3_600_000);
    expect(await look(trigger)).toMatchObject({ result: "fired", items: 10 });
    // All 58 ends and both questions, each once.
    expect(new Set(queued().map((q) => q.item.ref)).size).toBe(58);
    expect(queued().filter((q) => cards.some((c) => q.item.revision === `asks ${c}`))).toHaveLength(2);
    expect(queued()).toHaveLength(60);
    expect(await look(trigger)).toMatchObject({ result: "nothing_new" });
  });

  it("a project that is no longer saved is told", async () => {
    const { trigger } = runs();
    store.prepare("DELETE FROM saved_workspaces").run();
    expect(await look(trigger)).toMatchObject({ result: "source_error" });
    expect(notices()[0]?.body).toContain("isn't among the saved projects");
  });
});

describe("the owner deletes the trigger (D322)", () => {
  const page_ = { source: "web.page", filters: { page: "https://shop.test/tickets" }, interval_seconds: 3600 };
  const run_ = { source: "loomwright.runs", filters: { project: "harbour", ends: ["finished"] }, interval_seconds: 60 };
  const memories = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM poll_watches").pluck().get() as number;
  beforeEach(() => {
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/harbour', 't', 't')").run(join(tmp, "harbour"));
  });

  it.each([
    ["a web page", page_],
    ["a run's end", run_],
  ])("%s: it is looked for no more, and nothing of what it remembered stays", async (_what, spec) => {
    page = says("A");
    const { trigger, playbook } = make(spec);
    await look(trigger);
    expect(memories()).toBe(1);
    // A start that is owed goes with it too.
    const owed = { item: { ref: "page:x", revision: "1", title: "t", text: "old", url: "https://shop.test/" }, failed: 1, putOff: 0, first: clock.toISOString(), at: clock.toISOString() };
    store.prepare("UPDATE poll_watches SET given_json = ? WHERE trigger_id = ?").run(JSON.stringify([owed]), trigger);
    expect(removeTriggerAsOwner(store, trigger, clock)).toBe(true);
    expect(memories()).toBe(0);
    const before = looks;
    clock = new Date(clock.getTime() + 3 * 24 * 3_600_000);
    expect(await firePollTriggers(store, undefined, clock, undefined, { readPage })).toEqual([]);
    expect(looks).toBe(before);
    expect(queued()).toEqual([]);
    expect(notices()).toEqual([]);
    expect(store.prepare("SELECT status FROM playbooks WHERE id = ?").pluck().get(playbook)).toBe("enabled");
  });

  it("deleted while its page is being read: that look keeps nothing and starts nothing", async () => {
    const { trigger } = make(page_);
    for (const line of ["A", "B"]) {
      page = says(line);
      await look(trigger);
    }
    clock = new Date(getTrigger(store, trigger)?.next_fire_at as string);
    const meanwhile = async (): Promise<PageRead> => {
      removeTriggerAsOwner(store, trigger, clock);
      return page;
    };
    expect(await firePollTriggers(store, undefined, clock, undefined, { readPage: meanwhile })).toMatchObject([{ result: "skipped" }]);
    expect(memories()).toBe(0);
    expect(queued()).toEqual([]);
  });
});
