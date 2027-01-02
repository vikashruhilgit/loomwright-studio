// One film Frame made, and everything in it that plays (D345).
//
//   GET /frame/film?item=…   the finished film, its rough cut and the clip of each shot, from Frame's own `show --json`
//
// A rough cut is listed only with a fingerprint Frame gave for it: the one it asks about now, or the one that was approved.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { answerOf, isObject } from "./frame-ask.js";
import type { FrameDesk } from "./frame-ask.js";
import { filmFolders } from "./frame-pictures.js";
import type { ListedPicture, PictureShelf } from "./frame-pictures.js";
import { NO_ITEM, SHA, placeOf, refused, text } from "./frame-thing.js";
import type { Place } from "./frame-thing.js";

export interface FrameFilmPart {
  readonly what: "film" | "roughcut" | "shot";
  /** The shot's name in the script. Null for the other two. */
  readonly shot: string | null;
  /** The key it plays by. Null: its kind of file doesn't play here. */
  readonly clip: string | null;
  readonly sha: string;
  /** Frame has the owner's yes to this very file. */
  readonly approved: boolean;
}

export interface FrameFilmView {
  readonly item: string;
  readonly name: string;
  readonly title: string;
  readonly project: Place["project"];
  /** The step Frame is at, and what it is for. Null: the film is finished. */
  readonly step: { readonly name: string; readonly number: number; readonly of: number; readonly goal: string } | null;
  /** The newest of all first: the finished film, the rough cut, then the shots in the order of the script. */
  readonly parts: readonly FrameFilmPart[];
}

const FILM = ["film"] as const;
const PLAYS = /\.(mp4|m4v|mov|webm)$/i;

/** Frame's `show --json` of a film as the page needs it, or what is wrong with it. */
export function readFilm(answer: Readonly<Record<string, unknown>>, item: string, at: Place<"film">, clips: PictureShelf): FrameFilmView | string {
  if (answer.type !== "film" || answer.name !== at.name) return "it answered about something else";
  const { film, steps, shots, approvals, asks, finished } = answer;
  if (!isObject(film) || !Array.isArray(steps) || !Array.isArray(shots) || !Array.isArray(approvals)) return "its answer leaves something out";
  const found: (Omit<FrameFilmPart, "clip"> & { readonly file: string })[] = [];
  const filesOf = (thing: string): Readonly<Record<string, unknown>> => {
    const yes = (approvals as readonly unknown[]).find((a) => isObject(a) && a.thing === thing && a.current === true);
    return isObject(yes) && isObject(yes.files) ? yes.files : {};
  };
  const add = (what: FrameFilmPart["what"], shot: string | null, file: unknown, sha: unknown, approved: boolean): void => {
    if (typeof file === "string" && typeof sha === "string" && SHA.test(sha)) found.push({ what, shot, file, sha, approved });
  };
  if (isObject(finished)) add("film", null, finished.file, finished.sha, typeof finished.file === "string" && filesOf("edit")[finished.file] === finished.sha);
  const rough = `stories/${at.name}/rough_cut.mp4`;
  const yes = filesOf("roughcut")[rough];
  if (yes !== undefined) add("roughcut", null, rough, yes, true);
  else if (isObject(asks) && asks.file === rough) add("roughcut", null, rough, asks.sha, false);
  for (const s of shots as readonly unknown[]) {
    if (!isObject(s) || typeof s.shot !== "string") return "it lists a shot this Studio can't read";
    if (isObject(s.clip)) add("shot", s.shot.slice(0, 60), s.clip.file, s.clip.sha, s.clip.approved === true);
  }
  const keys = clips.put(`film:${at.dir}:${at.name}`, found.map(({ file, sha }): ListedPicture | null => (PLAYS.test(file) ? { dir: at.dir, folders: filmFolders(at.name), file, mark: sha, sha } : null)));
  const open = (steps as readonly unknown[]).find((s) => isObject(s) && s.state === "open");
  return {
    item,
    name: at.name,
    title: text(film.title, 200),
    project: at.project,
    step: isObject(open) && typeof open.name === "string" && typeof open.number === "number" ? { name: open.name, number: open.number, of: steps.length, goal: text(open.goal, 300) } : null,
    parts: found.map(({ what, shot, sha, approved }, i) => ({ what, shot, sha, approved, clip: keys[i] ?? null })),
  };
}

export function createFrameFilmRoutes(desk: FrameDesk, clips: PictureShelf): readonly ContributedRoute[] {
  const film = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const item = req.query.item;
    const at = placeOf(req.store, item, FILM);
    if (at === null || item === undefined || !desk.isThere(at.dir)) return NO_ITEM;
    const ask = desk.asker();
    if (!("program" in ask)) return refused(409, "frame_unavailable", ask.state === "old" ? `Frame ${ask.version ?? ""} is too old to show a film: it can from version 0.5.0` : "Frame isn't installed, or is switched off");
    const r = await desk.run(ask.program, at.dir, ["show", at.name, "--json", "--type", "film", "--quick"]);
    const answer = answerOf(r.text);
    const why = typeof answer === "string" ? (r.ok ? answer : r.reason) : answer.ok === true ? null : text(answer.error, 300) || r.reason;
    if (why !== null || typeof answer === "string") return refused(409, "frame_unavailable", `Frame can't show it: ${why}`);
    const view = readFilm(answer, item, at, clips);
    return typeof view === "string" ? refused(409, "frame_unavailable", `Frame can't show it: ${view}`) : { status: 200, body: view };
  };
  return Object.freeze([{ method: "GET", path: "/frame/film", handler: film }] satisfies ContributedRoute[]);
}
