// The Loomwright screen's routes (lc-1): `#/loomwright` and `#/loomwright/<workspace id>[/<tab>][?action=<name>]`
// parsed by `parseLoomwrightHash`, and the deep links `workspaceLink` and `actionLink` build, URL-encoded.
import { describe, expect, it } from "vitest";
import { APPROVED_SETUP_LINK, DEFAULT_LOOMWRIGHT_TAB, LOOMWRIGHT_TABS, actionLink, automateRunLink, doingLink, parseLoomwrightHash, workspaceLink } from "./route";

describe("parseLoomwrightHash", () => {
  it("reads #/loomwright (with or without a trailing slash) as the overview", () => {
    expect(parseLoomwrightHash("#/loomwright")).toEqual({ kind: "overview" });
    expect(parseLoomwrightHash("#/loomwright/")).toEqual({ kind: "overview" });
  });

  it("reads the approved setup's page, and nothing that only looks like it (D317)", () => {
    expect(parseLoomwrightHash(APPROVED_SETUP_LINK)).toEqual({ kind: "approved-setup" });
    expect(parseLoomwrightHash(`${APPROVED_SETUP_LINK}/1`).kind).not.toBe("approved-setup");
  });

  it("reads How Loomwright is doing, over every project or one (D286)", () => {
    expect(parseLoomwrightHash(doingLink())).toEqual({ kind: "doing", project: null });
    expect(parseLoomwrightHash(doingLink(4))).toEqual({ kind: "doing", project: 4 });
    expect(parseLoomwrightHash("#/loomwright/doing/")).toEqual({ kind: "doing", project: null });
    expect(parseLoomwrightHash("#/loomwright/doing?project=")).toEqual({ kind: "doing", project: null });
  });

  it("reads a workspace with no tab as its Requirements, with no action and no args", () => {
    expect(DEFAULT_LOOMWRIGHT_TAB).toBe("requirements");
    expect(parseLoomwrightHash("#/loomwright/7")).toEqual({ kind: "workspace", workspace: 7, tab: "requirements", action: null, args: {} });
    expect(parseLoomwrightHash("#/loomwright/7/")).toEqual({ kind: "workspace", workspace: 7, tab: "requirements", action: null, args: {} });
  });

  it("reads each project tab and the Actions area", () => {
    expect(LOOMWRIGHT_TABS).toEqual(["requirements", "runs", "queue", "lanes", "run-settings", "manager", "ai-routing", "cleanup", "setup", "insights", "actions"]);
    for (const tab of LOOMWRIGHT_TABS) expect(parseLoomwrightHash(`#/loomwright/12/${tab}`), tab).toMatchObject({ kind: "workspace", workspace: 12, tab });
  });

  it("reads ?action=<name> and every other field as the action's args, decoded", () => {
    expect(parseLoomwrightHash("#/loomwright/3/actions?action=janitor-act&ids=a%2Cb&note=a%20b")).toEqual({
      kind: "workspace",
      workspace: 3,
      tab: "actions",
      action: "janitor-act",
      args: { ids: "a,b", note: "a b" },
    });
    expect(parseLoomwrightHash("#/loomwright/3?action=x")).toMatchObject({ tab: "requirements", action: "x" });
    expect(parseLoomwrightHash("#/loomwright/3/actions?action=")).toMatchObject({ action: null, args: {} });
  });

  it("reads an unknown tab as Requirements, and a workspace that is not a positive integer id as the overview", () => {
    expect(parseLoomwrightHash("#/loomwright/7/nope")).toMatchObject({ kind: "workspace", workspace: 7, tab: "requirements" });
    for (const hash of ["#/loomwright/0", "#/loomwright/-1", "#/loomwright/abc", "#/loomwright/1.5", "#/loomwright/99999999999999999", "#/loomwright?action=x", "#/chat", "", "#/loomwright/%E0%A4%A"]) {
      expect(parseLoomwrightHash(hash), hash).toEqual({ kind: "overview" });
    }
  });

  it("opens an old Backlog link on Requirements, keeping its other query fields (D187)", () => {
    expect(parseLoomwrightHash("#/loomwright/7/backlog")).toEqual({ kind: "workspace", workspace: 7, tab: "requirements", action: null, args: {} });
    expect(parseLoomwrightHash("#/loomwright/7/backlog?thread=3&note=a%20b&action=x")).toEqual({ kind: "workspace", workspace: 7, tab: "requirements", action: "x", args: { thread: "3", note: "a b" } });
  });

  it("skips a field that is not valid percent-encoding, and keeps a field named __proto__ as a field, never the prototype", () => {
    const route = parseLoomwrightHash("#/loomwright/3/actions?action=a&bad=%E0%A4%A&__proto__=x&ok=1");
    expect(route).toMatchObject({ action: "a" });
    if (route.kind !== "workspace") throw new Error("not a workspace route");
    expect(Object.getPrototypeOf(route.args)).toBe(Object.prototype);
    expect(Object.keys(route.args)).toEqual(["__proto__", "ok"]);
    expect(Object.getOwnPropertyDescriptor(route.args, "__proto__")?.value).toBe("x");
  });
});

describe("workspaceLink and actionLink", () => {
  it("workspaceLink is #/loomwright/<id>/<tab>, Requirements by default", () => {
    expect(workspaceLink(4)).toBe("#/loomwright/4/requirements");
    expect(workspaceLink(4, "cleanup")).toBe("#/loomwright/4/cleanup");
  });

  it("actionLink opens the Actions area on the action, with its args in order", () => {
    expect(actionLink(4, "janitor-act")).toBe("#/loomwright/4/actions?action=janitor-act");
    expect(actionLink(4, "janitor-act", { ids: "r1", confirm: "yes" })).toBe("#/loomwright/4/actions?action=janitor-act&ids=r1&confirm=yes");
  });

  it("URL-encodes the action name and every arg name and value", () => {
    expect(actionLink(4, "a b")).toBe("#/loomwright/4/actions?action=a%20b");
    expect(actionLink(4, "x&y=z", { "a b": "c&d=e/f?#" })).toBe("#/loomwright/4/actions?action=x%26y%3Dz&a%20b=c%26d%3De%2Ff%3F%23");
  });

  it("round-trips through parseLoomwrightHash", () => {
    const args = { ids: "r1,r2", note: "a b & c", "é": "ü" };
    expect(parseLoomwrightHash(actionLink(9, "a b/c", args))).toEqual({ kind: "workspace", workspace: 9, tab: "actions", action: "a b/c", args });
  });

  it("refuses a workspace that is not a positive integer id, and args holding `action`", () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => actionLink(bad, "x"), String(bad)).toThrow(RangeError);
    expect(() => actionLink(1, "x", { action: "y" })).toThrow(/may not hold `action`/);
  });
});

describe("automateRunLink", () => {
  it("opens the Runs tab on the run, its id URL-encoded, and parses back to that run", () => {
    const link = automateRunLink(3, "automate 1&x=#y");
    expect(link).toBe("#/loomwright/3/runs?run=automate%201%26x%3D%23y");
    expect(parseLoomwrightHash(link)).toEqual({ kind: "workspace", workspace: 3, tab: "runs", action: null, args: { run: "automate 1&x=#y" } });
  });

  it("old Automate runs links open the Runs tab, keeping their run, lane file or plan (D188)", () => {
    expect(parseLoomwrightHash("#/loomwright/3/automate-runs")).toEqual({ kind: "workspace", workspace: 3, tab: "runs", action: null, args: {} });
    expect(parseLoomwrightHash("#/loomwright/3/automate-runs?run=automate-1-L2")).toEqual({ kind: "workspace", workspace: 3, tab: "runs", action: null, args: { run: "automate-1-L2" } });
    expect(parseLoomwrightHash("#/loomwright/3/automate-runs?plan=x%2F_BACKLOG-b.md")).toEqual({ kind: "workspace", workspace: 3, tab: "runs", action: null, args: { plan: "x/_BACKLOG-b.md" } });
  });
});
