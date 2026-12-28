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
import { writeAtomically } from "../write-atomically";

export const DOOR_FILENAME = "door.json";
const ASK = "kernel\n";
const ANSWER_WITHIN_MS = 5_000;
const MAX_ANSWER_LENGTH = 4096;

export type KeeperAnswer = { readonly state: "running"; readonly port: number; readonly token: string } | { readonly state: "starting" | "stopped" };

/** A name nothing else has. Off Windows (tests) a socket in `dir`. */
const newName = (dir: string): string => (process.platform === "win32" ? `\\\\.\\pipe\\loomwright-studio-${randomBytes(16).toString("hex")}` : join(dir, `${randomBytes(4).toString("hex")}.sock`));

export async function openDoor(dir: string, answer: () => KeeperAnswer): Promise<Server> {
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
      if (asked === ASK) socket.end(`${JSON.stringify({ code, ...answer() })}\n`);
      else if (!ASK.startsWith(asked)) socket.destroy();
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(name, done);
  });
  await writeAtomically(join(dir, DOOR_FILENAME), `${JSON.stringify({ name, code })}\n`);
  return server;
}

/** What the keeper says, or `undefined` when none answers. Never rejects. */
export async function askKeeper(dir: string): Promise<KeeperAnswer | undefined> {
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
    const socket = connect(name, () => socket.write(ASK));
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
    if (m.code !== code) return undefined;
    if (m.state === "running" && typeof m.port === "number" && Number.isInteger(m.port) && m.port >= 1 && m.port <= 65_535 && typeof m.token === "string") return { state: "running", port: m.port, token: m.token };
    return m.state === "starting" || m.state === "stopped" ? { state: m.state } : undefined;
  } catch {
    return undefined;
  }
}
