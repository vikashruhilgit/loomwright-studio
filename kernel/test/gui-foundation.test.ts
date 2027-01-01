// Phase 7 foundation (item 01): the `gui` feature's seams. Six empty parts in a
// fixed order, merged by the console's part merge under the name `gui`, and
// registered tenth (phase 8 then registers `automate` after it). Each phase 7
// screen item (03-08) fills in one part with routes only, and the generic pins below ("gui parts serve routes only")
// hold for each without an edit here.
import { describe, expect, it } from "vitest";
import { automateContribution } from "../src/automate/index.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { GUI_NAME, GUI_PARTS, guiContribution, guiContributionOf } from "../src/gui/index.js";
import type { GuiPart } from "../src/gui/index.js";

// Phase 8 item 23j added `paused-runs` (the owner's Resume); item 23s `discard-attempt` (the owner's Discard), last.
// lq1 added `run-queue` (the owner's run queue); D143 added `detect` (what this Mac has), last.
const PART_NAMES = ["tasks", "playbook-history", "schedules", "memory", "budget-audit", "settings", "paused-runs", "discard-attempt", "run-queue", "detect", "usage-alerts", "token-limits", "automations", "frame"];

describe("the gui feature (phase 7 foundation)", () => {
  it("is tenth in the registry, after integrations and before gateway, browser and automate (last), and merges with no conflict", () => {
    expect(SHIPPED_CONTRIBUTIONS).toHaveLength(13);
    expect(SHIPPED_CONTRIBUTIONS.map((c) => c.name).slice(8, 10)).toEqual(["integrations", GUI_NAME]);
    expect(SHIPPED_CONTRIBUTIONS[9]).toBe(guiContribution);
    expect(SHIPPED_CONTRIBUTIONS.at(-1)).toBe(automateContribution);
    expect(() => mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED)).not.toThrow();
    expect(mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).contributors.at(-1)).toBe("automate");
    expect(mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).contributors.at(-4)).toBe("gui");
  });

  it("names its fourteen parts in a fixed order: tasks, playbook-history, schedules, memory, budget-audit, settings, paused-runs, discard-attempt, run-queue, detect, usage-alerts, token-limits, automations, frame", () => {
    expect(GUI_NAME).toBe("gui");
    expect(GUI_PARTS.map((p) => p.name)).toEqual(PART_NAMES);
    expect(Object.isFrozen(GUI_PARTS)).toBe(true);
    for (const part of GUI_PARTS) expect(Object.isFrozen(part)).toBe(true);
  });

  it("holds no tools, subcommands or handlers in any part, and due work only in usage-alerts (D161's periodic pass) and token-limits (D327: the owner's answer to a stop)", () => {
    for (const part of GUI_PARTS) {
      expect(part.tools, part.name).toEqual([]);
      expect(part.subcommands ?? [], part.name).toEqual([]);
      expect(part.handlers, part.name).toEqual({});
      expect((part.dueWork ?? []).length, part.name).toBe(part.name === "usage-alerts" || part.name === "token-limits" ? 1 : 0);
    }
    // The merged contribution carries its name, its routes and the one due-work entry.
    expect(Object.keys(guiContribution)).toEqual(["name", "routes", "dueWork"]);
    expect(guiContribution.name).toBe("gui");
    expect(Object.isFrozen(guiContribution)).toBe(true);
  });

  it("holds exactly two GET routes in the playbook-history part (item 04), neither unauthenticated", () => {
    const part = GUI_PARTS.find((p) => p.name === "playbook-history");
    expect(part?.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /playbooks/:id/runs", "GET /playbooks/:id/versions"]);
    expect(part?.routes.some((r) => r.unauthenticated === true)).toBe(false);
    expect(part?.tools).toEqual([]);
    expect(part?.handlers).toEqual({});
  });

  it("serves no gui route unauthenticated: every gui route is an owner route that needs the API token", () => {
    const routes = GUI_PARTS.flatMap((p) => p.routes);
    expect(routes.filter((r) => r.unauthenticated === true).map((r) => `${r.method} ${r.path}`)).toEqual([]);
    expect(guiContribution.routes ?? []).toEqual(routes);
  });

  it("builds a contribution from the parts it is given, named gui, with the console's handler-conflict check", () => {
    const part = (name: string): GuiPart => Object.freeze({ name, tools: Object.freeze([]), routes: Object.freeze([]), handlers: Object.freeze({ message: () => undefined }) });
    expect(guiContributionOf([]).name).toBe("gui");
    expect(() => guiContributionOf([part("a"), part("b")])).toThrow(/a.*b|b.*a/);
  });
});
