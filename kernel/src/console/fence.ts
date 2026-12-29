// The owner's switch for the key fence (D235): `GET /fence`, `PUT /fence {sessions}`, and `studio fence [on|off]`.
// The API refuses the write to a session the kernel started (`isFenceWrite`).
import type { CliApiClient, CliSubcommandOutput, ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, ContributedSubcommand } from "../features/contribution.js";
import { workStarter } from "../sessions/work-user.js";
import { readFenceSetting, writeFenceSetting } from "../fence/setting.js";
import { errorOf } from "./pause.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

async function setRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = req.body as { sessions?: unknown } | null;
  const wanted = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 ? body.sessions : undefined;
  if (wanted !== "on" && wanted !== "off") return { status: 400, body: { error: "invalid_body", message: 'the body is {sessions}: "on" or "off"' } };
  return { status: 200, body: { sessions: writeFenceSetting(req.store, wanted, req.now()) } };
}

const fenceCommand: ContributedSubcommand = Object.freeze({
  name: "fence",
  help: "studio fence [on|off]",
  async run(args: readonly string[], client: CliApiClient, out: CliSubcommandOutput): Promise<number> {
    const [wanted, ...rest] = args;
    if (rest.length > 0 || (wanted !== undefined && wanted !== "on" && wanted !== "off")) {
      out.stderr.write("usage: studio fence [on|off]\n");
      return 2;
    }
    const res = wanted === undefined ? await client.request("GET", "/fence") : await client.request("PUT", "/fence", { sessions: wanted });
    const state = typeof res.body === "object" && res.body !== null ? (res.body as { sessions?: unknown }).sessions : undefined;
    if (res.status !== 200 || (state !== "on" && state !== "off")) {
      out.stderr.write(`studio: kernel API answered ${res.status} to /fence: ${errorOf(res.body)}\n`);
      return 1;
    }
    // On a PC another user runs the sessions, whatever this switch says: it only takes their box away.
    const boxes = workStarter() !== undefined;
    out.stdout.write(
      boxes
        ? state === "on"
          ? "on: Wright and crew members that can run commands each work in a closed box. Loomwright runs and other Loomwright commands have none: they can reach other sessions' projects and their shared folders, with a GitHub token and the crew's memory among them.\n"
          : "off: sessions that can run commands start without a box and can reach each other's projects and shared folders, with a GitHub token and the crew's memory among them (studio fence on turns it on)\n"
        : state === "on"
          ? "on: Wright and crew members that can run commands can't reach Studio's saved keys. Loomwright runs and other Loomwright commands still can.\n"
          : "off: sessions that can run commands start without the fence and could read Studio's saved keys (studio fence on turns it on)\n",
    );
    return 0;
  },
});

export const fencePart: ConsolePart = Object.freeze({
  ...emptyConsolePart("fence"),
  routes: Object.freeze([
    { method: "GET", path: "/fence", handler: async (req) => ({ status: 200, body: { sessions: readFenceSetting(req.store.dataDir) } }) },
    { method: "PUT", path: "/fence", handler: setRoute },
  ] satisfies ContributedRoute[]),
  subcommands: Object.freeze([fenceCommand]),
});
