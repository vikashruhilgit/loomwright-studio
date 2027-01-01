// One thing Frame made (D340), to the "Choose" drawing: one version large, the others under it, what a fresh viewer saw, and
// the owner's Approve. The press names the version on show and its fingerprint, and can't be made before that very picture
// is on the screen. With faults left it asks once more and names them.
import { useState } from "react";
import type { FrameThing, FrameVersion, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { Picture } from "./Picture";
import { titleOf } from "./Tile";
import { LIBRARY_HASH, projectHash } from "./useHash";

const READ = { action: "Open it", request: "GET /frame/thing", undone: "its versions can’t be shown", check: "Studio tries again by itself." };
const APPROVE = { action: "Approve the picture", request: "POST /frame/approve", undone: "nothing was approved", check: "Look at the picture again before you press it again." };
const FINISH = { action: "Make the finished file", request: "POST /frame/finish", undone: "it isn’t made", check: "See what this page says before you press it again." };
const LOOK = { action: "Have it looked at", request: "POST /frame/making/:id/look", undone: "nobody looks at it", check: "See what this page says before you press it again." };
const FINISHED = "finished";

/** Why the version on show can't be approved. */
function blockedWords(v: FrameVersion): string | null {
  switch (v.blocked) {
    case null:
      return null;
    case "rejected":
      return `You turned this one down${v.rejected === null || v.rejected === "" ? "." : `: ${v.rejected}`}`;
    case "changed":
      return "Its file has changed since it was checked, so it can’t be shown or approved.";
    case "viewer":
      return "A fresh viewer has to look at it before you can approve it.";
    case "too_large":
      return "Its file is too large for a fresh viewer to look at. Nobody can check it, so it can’t be approved here.";
    case "wrong_kind":
      return "Its file is of a kind a fresh viewer can’t look at. Nobody can check it, so it can’t be approved here.";
    case "list":
      return "What it is checked against has changed. You have to agree to that first, where you make it.";
    case "clip":
      return "Clips can’t be played or approved here yet.";
    case "closed":
      return "This step is already done.";
  }
}

const looked = (v: FrameVersion): boolean => v.seen !== null && v.seen.length > 0;
const right = (v: FrameVersion): string => (!looked(v) ? "Not looked at yet" : `${v.seen?.filter((s) => s.answer === "yes").length} of ${v.seen?.length}`);
/** `version 2`, `versions 1 and 3`. */
const named = (list: readonly FrameVersion[]): string => `${list.length === 1 ? "version" : "versions"} ${list.map((v) => v.id.slice(1)).join(", ").replace(/, (?=\d+$)/, " and ")}`;
const nameOf = (maker: string): string => maker.charAt(0).toUpperCase() + maker.slice(1);

/** Each line of the list, right or wrong, and whatever else is wrong with it. */
function Seen({ version }: { readonly version: FrameVersion }) {
  const more = version.faults.filter((f) => f.startsWith("Odd: ") || f.startsWith("Measured: "));
  return (
    <div className="frame-seen" data-testid="frame-seen">
      <h3>What a fresh viewer saw</h3>
      <ul>
        {version.seen?.map((s) => {
          const line = s.unwanted ? `Without: ${s.text}` : s.text;
          const word = s.answer === "yes" ? "Right" : s.answer === "no" ? "Wrong" : "Not sure";
          return (
            <li key={line} data-answer={s.answer}>
              <span className="frame-hidden">{word}: </span>
              {line}
              {s.answer === "yes" || s.saw === "" ? null : `: ${s.saw}`}
            </li>
          );
        })}
        {more.map((f) => (
          <li key={f} data-answer="no">
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Thing({ api, pollMs, item }: { readonly api: StudioBridge; readonly pollMs: number; readonly item: string }) {
  const { read, reload } = usePolledRead<FrameThing>(`frame-thing-${item}`, () => send(api, { method: "GET", path: "/frame/thing", query: { item } }), (t) => t.making?.status === "looking" || t.making?.status === "making", pollMs);
  const [picked, setPicked] = useState<string | null>(null);
  const [seen, setSeen] = useState(false);
  /** The picture on the screen now, or the one that couldn't be shown. */
  const [large, setLarge] = useState<{ readonly picture: string; readonly state: "shown" | "failed" } | null>(null);
  const [asking, setAsking] = useState<FrameVersion | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  /** Why the finished file couldn't be made, from the press just now. */
  const [finishing, setFinishing] = useState<string | null>(null);

  const thing = read.lastOk;
  const versions = thing?.versions ?? [];
  const making = thing?.making ?? null;
  const looking = making?.status === "looking";
  const waiting = versions.filter((v) => v.blocked === "viewer");
  const unfit = versions.filter((v) => v.blocked === "too_large" || v.blocked === "wrong_kind");
  const unseen = making !== null && !looking && making.status !== "making" && waiting.length > 0;
  const approved = thing?.approved ?? null;
  const has = (id: string | null | undefined): boolean => versions.some((v) => v.id === id) || (id === FINISHED && thing?.finished != null);
  const shown = [picked, FINISHED, approved?.version, thing?.best, versions.at(-1)?.id].find(has) ?? null;
  const version = versions.find((v) => v.id === shown);
  const picture = shown === FINISHED ? (thing?.finished ?? null) : (version?.picture ?? null);
  const onShow = large?.picture === picture ? large?.state : undefined;
  const isApproved = version !== undefined && approved?.version === version.id;
  const why = version === undefined || isApproved ? null : approved !== null && version.blocked === "closed" ? "Another version is approved." : blockedWords(version);

  const approve = async (v: FrameVersion): Promise<void> => {
    setAsking(null);
    setSending(true);
    setProblem(null);
    const reply = await send<FrameThing>(api, { method: "POST", path: "/frame/approve", body: { item, version: v.id, sha: v.sha, accept: v.faults } });
    if (reply.kind !== "ok") setProblem(replyFailed(reply, APPROVE));
    else setFinishing(reply.body.finish_message);
    setSending(false);
    reload();
  };
  const finish = async (): Promise<void> => {
    setSending(true);
    setProblem(null);
    const reply = await send<FrameThing>(api, { method: "POST", path: "/frame/finish", body: { item } });
    if (reply.kind !== "ok") setProblem(replyFailed(reply, FINISH));
    else setFinishing(reply.body.finish_message);
    setSending(false);
    reload();
  };
  const look = async (id: number): Promise<void> => {
    setSending(true);
    setProblem(null);
    const reply = await send(api, { method: "POST", path: "/frame/making/:id/look", params: { id: String(id) } });
    if (reply.kind !== "ok") setProblem(replyFailed(reply, LOOK));
    setSending(false);
    reload();
  };

  return (
    <div className="frame-thing" data-testid="frame-thing">
      <header>
        <Button variant="ghost" onClick={() => navigate(thing?.project == null ? LIBRARY_HASH : projectHash(thing.project.id))}>
          ‹ {thing?.project?.name ?? "Library"}
        </Button>
        <h2>{titleOf(thing?.name ?? "")}</h2>
        {version?.maker == null ? null : <small>Made with {nameOf(version.maker)}</small>}
        <span />
        {isApproved ? (
          <strong data-testid="frame-approved" data-here={approved?.here === true}>{approved?.here === true ? "Approved by you" : "Approved outside Studio"}</strong>
        ) : version !== undefined && version.blocked === null ? (
          <Button variant="primary" loading={sending} disabled={onShow !== "shown"} onClick={() => (version.faults.length === 0 ? void approve(version) : setAsking(version))}>
            Approve this one
          </Button>
        ) : null}
      </header>
      {approved !== null && !approved.here ? (
        <p className="frame-thing-note" role="status" data-testid="frame-outside">
          <b>Approved outside Studio.</b> Frame’s file says you approved version {approved.version.slice(1)}, but nobody pressed the button here. If that wasn’t you, ask the AI you make it with to open it again.
        </p>
      ) : null}
      {approved !== null && !approved.current ? (
        <p className="frame-thing-note" role="status">
          The approved picture’s file has changed since it was approved.
        </p>
      ) : null}
      {making?.message == null ? null : (
        <p className="frame-thing-note" role="status" data-testid="frame-fewer">
          Not every picture was made: {making.message}. What was sent may have counted against your plan, and Studio doesn’t send it again by itself.
        </p>
      )}
      {making?.status === "making" ? <p role="status">More pictures are being made.</p> : null}
      {looking ? <p role="status">A fresh viewer is looking at the pictures. You can approve one after that.</p> : null}
      {unseen && making !== null ? (
        <p className="frame-thing-note" role="status" data-testid="frame-unseen">
          {waiting.length === versions.length ? "No fresh viewer has looked at these pictures yet" : `No fresh viewer has looked at ${named(waiting)} yet`}{making.look_message === null ? "" : `: ${making.look_message}`}. One has to, before you can approve {waiting.length === versions.length ? "one" : "that"}.{" "}
          <Button size="row" loading={sending} onClick={() => void look(making.id)}>
            Have them looked at
          </Button>{" "}
          It uses Claude tokens.
        </p>
      ) : null}
      {unfit.length > 0 && approved === null ? (
        <p className="frame-thing-note" role="status" data-testid="frame-unfit">
          {titleOf(named(unfit))} {unfit.length === 1 ? "is" : "are"} {unfit.every((v) => v.blocked === "too_large") ? "too large" : "too large, or of the wrong kind,"} for a fresh viewer to look at, so {unfit.length === 1 ? "it" : "they"} can’t be checked or approved here. Asking again wouldn’t change that.{versions.some((v) => v.blocked === null) ? " You can still approve another one." : ""}
        </p>
      ) : null}
      {thing?.unfinished === true && approved?.here === true ? (
        <p className="frame-thing-note" role="status" data-testid="frame-unfinished">
          You approved it, but its finished file isn’t made{finishing === null ? "" : `: ${finishing}`}.{" "}
          <Button size="row" loading={sending} onClick={() => void finish()}>
            Make the finished file
          </Button>
        </p>
      ) : null}
      <FailureText failure={problem} testId="frame-thing-problem" />
      {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-thing-read" /> : null}
      <div className="frame-stage">
        {picture === null ? null : <Picture api={api} picture={picture} alt={shown === FINISHED ? "The finished GIF" : `Version ${version?.id.slice(1) ?? ""}`} onState={(p, state) => setLarge({ picture: p, state })} />}
        {thing !== undefined && versions.length === 0 ? <p className="frame-quiet">No pictures yet.</p> : null}
        {onShow === "failed" ? <p className="frame-quiet">Studio can’t show this picture, so it can’t be approved here.</p> : null}
        {picture === null && version !== undefined ? <p className="frame-quiet">{why ?? "There is no picture to show."}</p> : null}
        {seen && version !== undefined && looked(version) ? <Seen version={version} /> : null}
      </div>
      <footer>
        <div className="frame-strip" role="group" aria-label="Versions">
          {versions.map((v) => (
            <button key={v.id} type="button" aria-pressed={v.id === shown} aria-label={`Version ${v.id.slice(1)}, ${looked(v) ? `${right(v)} right` : "not looked at yet"}`} onClick={() => setPicked(v.id)}>
              {v.picture === null ? null : <Picture api={api} picture={v.picture} alt="" small />}
              <span>{v.moves ? "Clip" : right(v)}</span>
            </button>
          ))}
          {thing?.finished == null ? null : (
            <button type="button" aria-pressed={shown === FINISHED} onClick={() => setPicked(FINISHED)}>
              <Picture api={api} picture={thing.finished} alt="" small />
              <span>Finished</span>
            </button>
          )}
        </div>
        {why === null || picture === null ? null : <p className="frame-quiet">{why}</p>}
        {version === undefined || !looked(version) ? null : (
          <Button aria-pressed={seen} onClick={() => setSeen(!seen)}>
            What a fresh viewer saw
          </Button>
        )}
      </footer>
      {asking === null ? null : (
        <Dialog kind="decision" title="Approve it with these faults?" description={`Version ${asking.id.slice(1)} isn’t right everywhere:`} action={{ label: "Approve it anyway", onAction: () => void approve(asking) }} onCancel={() => setAsking(null)}>
          <ul className="frame-faults">
            {asking.faults.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
