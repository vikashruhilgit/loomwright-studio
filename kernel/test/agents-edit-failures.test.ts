// D198: an Edit's save that is interrupted. `node:fs` is the real one with two hooks: one runs as the first temporary
// file is written (after the save's checks, before its commit), the other can refuse a rename.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ onTemp: undefined as (() => void) | undefined, refuseRenameTo: undefined as string | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      fs.writeFileSync(...args);
      const run = hooks.onTemp;
      if (run !== undefined && String(args[0]).endsWith(".tmp")) {
        hooks.onTemp = undefined;
        run();
      }
    },
    renameSync: (from: string, to: string) => {
      if (hooks.refuseRenameTo !== undefined && to.endsWith(hooks.refuseRenameTo)) throw new Error("rename refused");
      fs.renameSync(from, to);
    },
  };
});

const { agentFilePaths, agentSettingsPath, createAgent } = await import("../src/agents/index.js");
const { editForm, saveEdit } = await import("../src/agents/edit.js");
const { savedChoice } = await import("../src/budget/token-limits.js");
const { events, loopEnv } = await import("./loop-helpers.js");

let env: ReturnType<typeof loopEnv>;
let settings: string;
let role: string;
beforeEach(() => {
  env = loopEnv("2026-12-24T10:00:00.000Z");
  const work = join(dirname(env.dataDir), "work");
  mkdirSync(work);
  const made = createAgent(
    env.store,
    env.dataDir,
    { id: "mason", display_name: "Mason", avatar: { shape: "crab", hue: "crew-teal" }, persona: "Old.", duties: ["Fix bugs."], boundaries: [], model: "sonnet", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [], never: [] }, workspaces: [work] },
    { by: "owner", homeDir: dirname(env.dataDir) },
    new Date("2026-12-24T10:00:00.000Z"),
  );
  expect(made).toMatchObject({ ok: true });
  settings = agentSettingsPath(env.dataDir, "mason");
  role = agentFilePaths(env.dataDir, "mason").memory[0] as string;
});
afterEach(() => {
  hooks.onTemp = undefined;
  hooks.refuseRenameTo = undefined;
  env.cleanup();
});

const request = (body?: unknown) => ({ store: env.store, params: { id: "mason" }, query: new URLSearchParams(), body, now: env.now }) as never;
const save = async (limit = vi.fn()) => {
  const { version } = (await editForm(request())).body as { version: string };
  return { limit, answer: await saveEdit(request({ version, changes: { persona: "New.", effort: "high", limits: { tokens_per_day: 5 } } }), limit) };
};
const state = () => [readFileSync(settings, "utf8"), readFileSync(role, "utf8"), env.store.prepare("SELECT * FROM agents").all(), events(env.store, "agent_updated").length, readdirSync(dirname(settings)), readdirSync(dirname(role))];

describe("what happens at a token number (D327)", () => {
  const choice = () => savedChoice(env.store, { scope: "agent", key: "mason" });
  const send = async (changes: object, at_limit?: object) => saveEdit(request({ version: ((await editForm(request())).body as { version: string }).version, changes, at_limit }), vi.fn());
  it("is saved with the form, also by itself, and only where there is a number", async () => {
    expect((await send({})).status).toBe(400);
    expect((await send({}, { tokens_per_day: "wait" })).body).toMatchObject({ changed: false });
    expect(choice()).toBeNull();
    expect((await send({ limits: { tokens_per_day: 5 } }, { tokens_per_day: "wait" })).status).toBe(200);
    expect(choice()).toBe("wait");
    expect((await send({}, { tokens_per_day: "tell" })).body).toMatchObject({ changed: true });
    expect(choice()).toBe("tell");
    expect((await send({ limits: { tokens_per_day: null } })).status).toBe(200);
    expect(choice()).toBeNull();
  });
  it("changes nothing when the save itself fails", async () => {
    hooks.refuseRenameTo = "mason.json";
    await expect(send({ limits: { tokens_per_day: 5 } })).rejects.toThrow("rename refused");
    expect(choice()).toBeNull();
  });
});

describe("an Edit's save that is interrupted", () => {
  it("puts everything back when the second file can't be replaced", async () => {
    const before = state();
    hooks.refuseRenameTo = "mason.json";
    await expect(save()).rejects.toThrow("rename refused");
    expect(state()).toEqual(before);
  });

  it.each(["settings", "role"])("keeps a change made to the %s file after the check, and saves nothing", async (which) => {
    const file = which === "settings" ? settings : role;
    const theirs = which === "settings" ? JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), model: "haiku" }) : "mine\n";
    hooks.onTemp = () => writeFileSync(file, theirs);
    const { answer, limit } = await save();
    expect(answer).toMatchObject({ status: 409, body: { error: "changed" } });
    expect(readFileSync(file, "utf8")).toBe(theirs);
    expect(events(env.store, "agent_updated")).toEqual([]);
    expect(readdirSync(dirname(settings)).concat(readdirSync(dirname(role))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(limit).not.toHaveBeenCalled();
  });

  it("says when a saved daily token limit changed, and only then", async () => {
    const { answer, limit } = await save();
    expect(answer.status).toBe(200);
    expect(limit).toHaveBeenCalledExactlyOnceWith(env.store, "mason", expect.any(String));
    expect((await save(limit)).answer.body).toMatchObject({ changed: false });
    expect(limit).toHaveBeenCalledTimes(1);
  });
});
