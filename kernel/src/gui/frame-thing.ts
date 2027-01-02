// One thing Frame made: its versions, what a fresh viewer saw, and the owner's Approve (D340).
//
//   GET  /frame/thing?item=…     its versions, from Frame's own `show --json`
//   GET  /frame/picture/:key     one picture Frame listed, as data (`./frame-pictures.ts`)
//   POST /frame/approve          {item, version, sha, accept}   the owner's press, and nobody else's
//   POST /frame/finish           {item}   a still's finished file, when it couldn't be made right after the press
//
// Approving is only for the owner's own app: a session and the command line are refused, Wright has no tool for it, and it
// is no card, so it can't be said by voice (D243). The press names the version and the fingerprint of the picture that was
// on show. Studio reads that picture again first, and Frame compares the fingerprint once more (`--sha`), so a file that
// changed in between isn't approved. Faults that are left are named in the press itself (`accept`): if they are others by
// now, the owner is asked again.
//
// Each press is also an event of Studio's own, written before Frame is asked: if its answer is lost, the page still knows
// that the owner pressed. Another program can write "approved" into Frame's files, and the page says so when there is no
// press for it. A still needs no AI after that, so Studio has Frame make its finished file at once (D341).
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { FIRST_COPYING_VERSION, SHARED_DIR, answerOf, isObject } from "./frame-ask.js";
import type { FrameDesk } from "./frame-ask.js";
import { readPicture } from "./frame-pictures.js";
import { isNewerRelease } from "../loomwright/update-state.js";
import { forViewer, makingOf } from "./frame-make.js";
import type { FrameUnfit } from "./frame-make.js";
import type { ListedPicture, PictureShelf } from "./frame-pictures.js";

/** What Frame keeps as the owner's words. Constants: the press is the yes. */
const YES = "Yes, I approve this picture. Pressed in Studio.";
const YES_WITH_FAULTS = "Yes, I approve this picture with the faults I was shown. Pressed in Studio.";
/** As Frame allows a name, so it can never be read as an option. */
export const THING_NAME = /^[a-z0-9][a-z0-9-]{0,199}$/;
export const SHA = /^[0-9a-f]{64}$/;
type ThingType = "photo" | "gif" | "clip";

/** Why a version can't be approved here, or null when it can. */
export type FrameBlocked = "rejected" | "changed" | "viewer" | "list" | "closed" | "clip" | FrameUnfit;

export interface FrameVersion {
  readonly id: string;
  readonly moves: boolean;
  /** A still, or a clip that is a GIF. */
  readonly picture: string | null;
  /** The key it plays by (D345). */
  readonly clip: string | null;
  readonly sha: string;
  /** Which AI made it, as Frame keeps it. */
  readonly maker: string | null;
  readonly rejected: string | null;
  /** What a fresh viewer answered, line by line. Null: nobody has looked. */
  readonly seen: readonly { readonly text: string; readonly unwanted: boolean; readonly answer: "yes" | "no" | "unsure"; readonly saw: string }[] | null;
  /** Everything wrong with it, in words: what the viewer missed or found odd, and what Frame measured. */
  readonly faults: readonly string[];
  readonly blocked: FrameBlocked | null;
}

export interface FrameThingView {
  readonly item: string;
  readonly name: string;
  readonly kind: "still" | "moving";
  /** The film or series it is in. */
  readonly project: { readonly id: number; readonly name: string } | null;
  readonly words: string;
  readonly versions: readonly FrameVersion[];
  readonly best: string | null;
  /** The approved picture. `here`: the owner pressed Approve for it in Studio. */
  readonly approved: { readonly version: string; readonly here: boolean; readonly current: boolean } | null;
  /** The finished GIF. */
  readonly finished: string | null;
  /** The finished clip. */
  readonly finished_clip: string | null;
  /** An approved still whose finished file isn't made. */
  readonly unfinished: boolean;
  /** Why it couldn't be made just now. */
  readonly finish_message: string | null;
  /** How it was made on this page, and whether a viewer is looking (D341). Null: it was made elsewhere. */
  readonly making: ReturnType<typeof makingOf>;
}

export interface Place<T = ThingType> {
  readonly dir: string;
  readonly type: T;
  readonly name: string;
  readonly project: FrameThingView["project"];
}

export const refused = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });
export const NO_ITEM = refused(404, "item_not_found", "that isn't there any more");
export const text = (v: unknown, max = 2000): string => (typeof v === "string" ? v.slice(0, max) : "");

const TYPES: readonly ThingType[] = ["photo", "gif", "clip"];

/** Where the thing with this id is, if it is of one of these types. The id is Studio's own, and every part of it is looked up or checked. */
export function placeOf<T extends string>(store: Store, item: unknown, types: readonly T[]): Place<T> | null {
  const m = typeof item === "string" ? /^(made|in:([1-9]\d{0,14})):([a-z]+):([a-z0-9-]+)$/.exec(item) : null;
  const name = m?.[4];
  const type = types.find((t) => t === m?.[3]);
  if (m === null || name === undefined || type === undefined || !THING_NAME.test(name)) return null;
  if (m[2] === undefined) return { dir: SHARED_DIR, type, name, project: null };
  const row = store.prepare<[number], { id: number; name: string; dir: string }>("SELECT id, name, dir FROM frame_projects WHERE id = ?").get(Number(m[2]));
  return row === undefined ? null : { dir: row.dir, type, name, project: { id: row.id, name: row.name } };
}

/** Frame's `show --json` of one thing as the page needs it, or what is wrong with it. A version this file can't read spoils it. */
export function readThing(answer: Readonly<Record<string, unknown>>, item: string, at: Place, shelf: PictureShelf, clips: PictureShelf, here: (version: string, sha: string) => boolean): Omit<FrameThingView, "making"> | string {
  if (answer.type !== at.type || answer.name !== at.name) return "it answered about something else";
  const { versions, list, stages, approvals, agreed, finished } = answer;
  if (!Array.isArray(versions) || !Array.isArray(list) || !Array.isArray(stages) || !Array.isArray(approvals)) return "its answer leaves something out";
  const lines = new Map<string, { text: string; unwanted: boolean }>();
  for (const l of list as readonly unknown[]) if (isObject(l) && typeof l.id === "string") lines.set(l.id, { text: text(l.text), unwanted: l.sort === "never" });
  const open = (stages as readonly unknown[]).find((s) => isObject(s) && s.state === "open");
  const stage = isObject(open) ? open.name : null;
  const listAgreed = isObject(agreed) && agreed.current === true;
  const fileOf = (file: string, sha: string): ListedPicture => ({ dir: at.dir, folders: [`frame-work/${at.name}`], file, mark: sha, sha });

  const rows: Omit<FrameVersion, "picture" | "clip">[] = [];
  const files: (ListedPicture | null)[] = [];
  const plays: (ListedPicture | null)[] = [];
  for (const v of versions as readonly unknown[]) {
    if (!isObject(v) || typeof v.id !== "string" || !/^v[1-9]\d{0,5}$/.test(v.id) || typeof v.file !== "string" || typeof v.sha !== "string" || !SHA.test(v.sha) || (v.stage !== "still" && v.stage !== "move")) return "it lists a version this Studio can't read";
    if (!(v.answers === null || Array.isArray(v.answers)) || !Array.isArray(v.extra) || !Array.isArray(v.measured)) return "it lists a version this Studio can't read";
    const seen: { text: string; unwanted: boolean; answer: "yes" | "no" | "unsure"; saw: string }[] = [];
    for (const a of (v.answers ?? []) as readonly unknown[]) {
      if (!isObject(a) || typeof a.id !== "string" || (a.answer !== "yes" && a.answer !== "no" && a.answer !== "unsure")) return "it has a viewer's answer this Studio can't read";
      const line = lines.get(a.id) ?? { text: a.id, unwanted: false };
      seen.push({ ...line, answer: a.answer, saw: text(a.saw) });
    }
    const faults = [
      ...seen.flatMap((s) => (s.answer === "yes" ? [] : [`${s.answer === "unsure" ? "Not sure: " : s.unwanted ? "There, but not wanted: " : ""}${s.text}${s.saw === "" ? "" : ` (${s.saw})`}`])),
      ...(v.extra as readonly unknown[]).map((x) => `Odd: ${text(x)}`),
      ...(v.measured as readonly unknown[]).map((x) => `Measured: ${text(x)}`),
    ];
    const blocked: FrameBlocked | null =
      v.rejected !== false ? "rejected" : v.unchanged !== true ? "changed" : v.stage === "move" ? "clip" : v.stage !== stage ? "closed" : !listAgreed ? "list" : v.waiting_for_viewer !== false || v.answers === null ? "viewer" : null;
    rows.push({ id: v.id, moves: v.stage === "move", sha: v.sha, maker: typeof v.maker === "string" && v.maker !== "" ? v.maker.slice(0, 60) : null, rejected: v.rejected === true ? text(v.why_rejected) : null, seen: v.answers === null ? null : seen, faults, blocked });
    const listed = v.unchanged === true ? fileOf(v.file, v.sha) : null;
    const asPicture = v.stage === "still" || v.file.toLowerCase().endsWith(".gif");
    files.push(asPicture ? listed : null);
    plays.push(asPicture ? null : listed);
  }
  const result = isObject(finished) && finished.current === true && typeof finished.file === "string" && typeof finished.sha === "string" && SHA.test(finished.sha) ? fileOf(finished.file, finished.sha) : null;
  const keys = shelf.put(`thing:${at.dir}:${at.name}`, [...files, at.type === "gif" ? result : null]);
  const clipKeys = clips.put(`thing:${at.dir}:${at.name}`, [...plays, at.type === "clip" ? result : null]);
  const yes = (approvals as readonly unknown[]).find((a) => isObject(a) && a.stage === "still");
  return {
    item,
    name: at.name,
    kind: at.type === "photo" ? "still" : "moving",
    project: at.project,
    words: text(answer.words),
    versions: rows.map((r, i) => ({ ...r, picture: keys[i] ?? null, clip: clipKeys[i] ?? null })),
    best: typeof answer.best === "string" ? answer.best : null,
    approved: isObject(yes) && typeof yes.version === "string" && typeof yes.sha === "string" ? { version: yes.version, here: here(yes.version, yes.sha), current: yes.current === true } : null,
    finished: keys.at(-1) ?? null,
    finished_clip: clipKeys.at(-1) ?? null,
    unfinished: at.type === "photo" && isObject(yes) && yes.current === true && !(isObject(finished) && finished.current === true),
    finish_message: null,
  };
}

export function createFrameThingRoutes(desk: FrameDesk, shelf: PictureShelf, clips: PictureShelf): readonly ContributedRoute[] {
  /** Whether a picture can be looked at, by its fingerprint: the same bytes are never read twice for it. */
  const fits = new Map<string, FrameUnfit | null>();
  /** A viewer this page asks can't look at every picture. Such a one waits for nothing that the owner could press. */
  async function fitting<V extends Pick<FrameThingView, "versions">>(view: V, making: FrameThingView["making"], version: string): Promise<V> {
    // A newer Frame makes a copy of its own for a viewer, so nothing is too large.
    if (making === null || version === FIRST_COPYING_VERSION || isNewerRelease(FIRST_COPYING_VERSION, version)) return view;
    const versions = await Promise.all(
      view.versions.map(async (v): Promise<FrameVersion> => {
        const listed = v.blocked === "viewer" && v.picture !== null ? shelf.get(v.picture) : undefined;
        if (listed === undefined) return v;
        if (!fits.has(v.sha)) {
          const got = await forViewer(desk, listed);
          if (typeof got === "object" && "why" in got) return v;
          if (fits.size > 500) fits.clear();
          fits.set(v.sha, typeof got === "string" ? got : null);
        }
        return { ...v, blocked: fits.get(v.sha) ?? v.blocked };
      }),
    );
    return { ...view, versions };
  }

  /** What Frame says about it now. */
  async function look(store: Store, item: unknown): Promise<{ readonly view: FrameThingView; readonly at: Place; readonly program: string } | ContributedRouteResponse> {
    const at = placeOf(store, item, TYPES);
    if (at === null || !desk.isThere(at.dir)) return NO_ITEM;
    const ask = desk.asker();
    if (!("program" in ask)) return refused(409, "frame_unavailable", ask.state === "old" ? `Frame ${ask.version ?? ""} is too old to show its versions: it can from version 0.5.0` : "Frame isn't installed, or is switched off");
    const r = await desk.run(ask.program, at.dir, ["show", at.name, "--json", "--type", "request", "--quick"]);
    const answer = answerOf(r.text);
    const why = typeof answer === "string" ? (r.ok ? answer : r.reason) : answer.ok === true ? null : text(answer.error, 300) || r.reason;
    if (why !== null || typeof answer === "string") return refused(409, "frame_unavailable", `Frame can't show it: ${why}`);
    const view = readThing(answer, item as string, at, shelf, clips, (version, sha) => pressedHere(store, item as string, version, sha));
    const making = at.project === null && at.type === "photo" ? makingOf(store, at.name) : null;
    return typeof view === "string" ? refused(409, "frame_unavailable", `Frame can't show it: ${view}`) : { view: { ...(await fitting(view, making, ask.version)), making }, at, program: ask.program };
  }

  /** The newest word on that very picture is the owner's press, not Frame's no. */
  const pressedHere = (store: Store, item: string, version: string, sha: string): boolean =>
    (store.prepare<[string, string, string], string>("SELECT kind FROM events WHERE kind IN ('frame_approve_pressed', 'frame_approved', 'frame_not_approved') AND json_extract(payload_json, '$.item') = ? AND json_extract(payload_json, '$.version') = ? AND json_extract(payload_json, '$.sha') = ? ORDER BY id DESC LIMIT 1").pluck().get(item, version, sha) ?? "frame_not_approved") !== "frame_not_approved";

  const thing = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const seen = await look(req.store, req.query.item);
    return "view" in seen ? { status: 200, body: seen.view } : seen;
  };

  const picture = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const listed = shelf.get(req.params.key ?? "");
    if (listed === undefined) return refused(404, "picture_not_listed", "Frame didn't list that picture");
    const got = await readPicture(desk.home, desk.rootName, listed);
    return typeof got === "string" ? refused(404, "picture_not_shown", `that picture can't be shown: ${got}`) : { status: 200, body: { type: got.type, data: got.bytes.toString("base64") } };
  };

  const approve = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client !== "app") return refused(403, "owner_only", "only the owner approves a picture, with the button in Studio");
    const b = req.body;
    if (!isObject(b) || Object.keys(b).sort().join() !== "accept,item,sha,version" || typeof b.version !== "string" || typeof b.sha !== "string" || !SHA.test(b.sha) || !Array.isArray(b.accept) || !b.accept.every((x) => typeof x === "string")) return refused(400, "invalid_body", "an approval names the picture, its fingerprint and the faults that were shown");
    const stopped = (): boolean => req.killSwitch?.state().engaged !== false;
    const STOPPED = refused(409, "kill_switch_engaged", "everything is stopped: nothing is approved until you resume");
    if (stopped()) return STOPPED;
    const before = await look(req.store, b.item);
    if (!("view" in before)) return before;
    const { view, at, program } = before;
    const v = view.versions.find((x) => x.id === b.version);
    if (v === undefined) return NO_ITEM;
    if (v.sha !== b.sha || v.blocked === "changed") return refused(409, "picture_changed", "this isn't the picture you saw any more");
    if (v.blocked !== null) return refused(409, "not_approvable", "this version can't be approved now");
    const listed = v.picture === null ? undefined : shelf.get(v.picture);
    const shown = listed === undefined ? "" : await readPicture(desk.home, desk.rootName, listed);
    if (typeof shown === "string") return refused(409, "not_approvable", "Studio can't show this picture, so it can't be approved here");
    if (JSON.stringify(b.accept) !== JSON.stringify(v.faults)) return refused(409, "faults_left", "what is wrong with it isn't what you were shown");
    // Frame was asked in between, so the kill switch is asked again.
    if (stopped()) return STOPPED;
    const faults = v.faults.length > 0;
    const about = { item: view.item, name: view.name, project: view.project?.name ?? null, version: v.id, sha: v.sha };
    appendEvent(req.store, "frame_approve_pressed", NO_REF, about, req.now().toISOString());
    const r = await desk.run(program, at.dir, ["approve", at.name, v.id, "--words", faults ? YES_WITH_FAULTS : YES, "--sha", v.sha, "--json", ...(faults ? ["--even-so"] : [])]);
    if (!r.ok) {
      const answer = answerOf(r.text);
      // Without a no of Frame's own, nobody knows: it may have been written down before the answer was lost.
      // Not a 4xx: the page reads those as "nothing was approved".
      if (typeof answer === "string") return refused(502, "approval_unknown", `Frame didn't answer (${r.reason}), so it may be approved or not`);
      appendEvent(req.store, "frame_not_approved", NO_REF, about, req.now().toISOString());
      return refused(409, "not_approved", `Frame didn't approve it: ${text(answer.error, 300) || r.reason}`);
    }
    appendEvent(req.store, "frame_approved", NO_REF, { ...about, faults: v.faults }, req.now().toISOString());
    return at.type === "photo" ? finished(req, at, view, program) : thing({ ...req, query: { item: view.item } });
  };

  /** A still is finished by a copy of the approved picture, so no AI is asked for it. */
  async function finished(req: ContributedRouteRequest, at: Place, view: FrameThingView, program: string): Promise<ContributedRouteResponse> {
    const r = req.killSwitch?.state().engaged === false ? await desk.run(program, at.dir, ["finish", at.name, "--json"]) : null;
    const answer = r === null ? null : answerOf(r.text);
    const why = r === null ? "everything was stopped" : r.ok ? null : (isObject(answer) ? text(answer.error, 300) : "") || r.reason;
    appendEvent(req.store, "frame_finished", NO_REF, { item: view.item, name: view.name, ok: why === null }, req.now().toISOString());
    const after = await thing({ ...req, query: { item: view.item } });
    return after.status === 200 ? { status: 200, body: { ...(after.body as FrameThingView), finish_message: why } } : after;
  }

  const finish = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client !== "app") return refused(403, "owner_only", "only the owner finishes a picture here");
    if (!isObject(req.body) || Object.keys(req.body).join() !== "item") return refused(400, "invalid_body", "name the picture");
    if (req.killSwitch?.state().engaged !== false) return refused(409, "kill_switch_engaged", "everything is stopped: nothing is made until you resume");
    const seen = await look(req.store, req.body.item);
    if (!("view" in seen)) return seen;
    // Finishing follows the owner's own yes, never one somebody else wrote.
    if (!seen.view.unfinished || seen.view.approved?.here !== true) return refused(409, "nothing_to_finish", "there is no approved picture to finish");
    return finished(req, seen.at, seen.view, seen.program);
  };

  return Object.freeze([
    { method: "GET", path: "/frame/thing", handler: thing },
    { method: "GET", path: "/frame/picture/:key", handler: picture },
    { method: "POST", path: "/frame/approve", handler: approve },
    { method: "POST", path: "/frame/finish", handler: finish },
  ] satisfies ContributedRoute[]);
}
