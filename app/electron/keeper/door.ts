// Where the app asks the keeper for the kernel's port and token. It is a named pipe of Windows' own, so neither is ever in
// a file. A small file in the owner's folder holds the pipe's name and a code, both new with each start of the keeper:
//
// - Another user of the PC can't read that file. They could see the pipe's name in Windows' list, but Windows lets them
//   only read from it, and the keeper says nothing until it is asked.
// - The answer carries the code, so the app never takes another program's pipe for the keeper's.
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";
import { join } from "node:path";
import type { KernelUpdate } from "../../src/api/contract";
import { writeAtomically } from "../write-atomically";

export const DOOR_FILENAME = "door.json";
const ANSWER_WITHIN_MS = 5_000;
const MAX_ANSWER_LENGTH = 4096;

export type KeeperAnswer = { readonly state: "running"; readonly port: number; readonly token: string } | { readonly state: "starting" | "stopped" };

/** What the app may ask: where the kernel is, how its update is, and the owner's yes and "don't wait" to it. Each is one line. */
export const DOOR_WORDS = ["kernel", "update", "update start", "update stop"] as const;
export type DoorWord = (typeof DOOR_WORDS)[number];

/** A name nothing else has. Off Windows (tests) a socket in `dir`. */
const newName = (dir: string): string => (process.platform === "win32" ? `\\\\.\\pipe\\loomwright-studio-${randomBytes(16).toString("hex")}` : join(dir, `${randomBytes(4).toString("hex")}.sock`));

export async function openDoor(dir: string, answer: (word: DoorWord) => KeeperAnswer | KernelUpdate): Promise<Server> {
  await mkdir(dir, { recursive: true });
  const name = newName(dir);
  const code = randomBytes(32).toString("hex");
  const server = createServer((socket) => {
    socket.setTimeout(ANSWER_WITHIN_MS, () => socket.destroy());
    socket.on("error", () => undefined);
    socket.setEncoding("utf8");
    let asked = "";
    socket.on("data", (text: string) => {
      asked += text;
      const word = DOOR_WORDS.find((one) => asked === `${one}\n`);
      if (word !== undefined) socket.end(`${JSON.stringify({ code, ...answer(word) })}\n`);
      else if (!DOOR_WORDS.some((one) => `${one}\n`.startsWith(asked))) socket.destroy();
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(name, done);
  });
  // The app asks at this very moment and has the old one open. That one leads to a keeper that is gone.
  await writeAtomically(join(dir, DOOR_FILENAME), `${JSON.stringify({ name, code })}\n`, { aside: true });
  return server;
}

/** The keeper's answer to one word, or `undefined` when none answers. Never rejects. */
async function askDoor(dir: string, word: DoorWord): Promise<Record<string, unknown> | undefined> {
  let name: string;
  let code: string;
  try {
    ({ name, code } = JSON.parse(await readFile(join(dir, DOOR_FILENAME), "utf8")) as { name: string; code: string });
    if (typeof name !== "string" || typeof code !== "string" || code.length !== 64) return undefined;
  } catch {
    return undefined;
  }
  const text = await new Promise<string>((done) => {
    let got = "";
    const socket = connect(name, () => socket.write(`${word}\n`));
    const settle = (): void => {
      socket.destroy();
      done(got);
    };
    socket.setTimeout(ANSWER_WITHIN_MS, settle);
    socket.setEncoding("utf8");
    socket.on("data", (part: string) => {
      got += part;
      if (got.endsWith("\n") || got.length > MAX_ANSWER_LENGTH) settle();
    });
    socket.on("error", settle);
    socket.on("close", settle);
  });
  try {
    const m = JSON.parse(text) as Record<string, unknown>;
    return m.code === code ? m : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether no keeper is there: there is no door, or nothing listens behind it. Windows removes the pipe with the program
 * that made it. A keeper that is only slow to answer is there, and so is one that can't be asked.
 */
export async function noKeeper(dir: string): Promise<boolean> {
  let door: { name?: unknown } | null;
  try {
    door = JSON.parse(await readFile(join(dir, DOOR_FILENAME), "utf8")) as typeof door;
  } catch (err) {
    // A damaged file leads to no keeper.
    return err instanceof SyntaxError || (err as { code?: string }).code === "ENOENT";
  }
  const name = door?.name;
  if (typeof name !== "string" || name === "") return true;
  return new Promise((done) => {
    const socket = connect(name);
    const settle = (none: boolean): void => {
      socket.destroy();
      done(none);
    };
    socket.setTimeout(ANSWER_WITHIN_MS, () => settle(false));
    socket.once("connect", () => settle(false));
    socket.on("error", (err: { code?: string }) => settle(err.code === "ENOENT" || err.code === "ECONNREFUSED"));
  });
}

/** Where the kernel is, or `undefined` when no keeper answers. */
export async function askKeeper(dir: string): Promise<KeeperAnswer | undefined> {
  const m = await askDoor(dir, "kernel");
  if (m === undefined) return undefined;
  if (m.state === "running" && typeof m.port === "number" && Number.isInteger(m.port) && m.port >= 1 && m.port <= 65_535 && typeof m.token === "string") return { state: "running", port: m.port, token: m.token };
  return m.state === "starting" || m.state === "stopped" ? { state: m.state } : undefined;
}

/** How the kernel's update is, after `word` was passed on. No keeper, no update. The app and its keeper are one program, so the answer has the shape it was sent in. */
export async function askUpdate(dir: string, word: Exclude<DoorWord, "kernel"> = "update"): Promise<KernelUpdate> {
  const answer = await askDoor(dir, word);
  if (answer === undefined) return { state: "none" };
  const { code: _code, ...state } = answer;
  return state as unknown as KernelUpdate;
}
