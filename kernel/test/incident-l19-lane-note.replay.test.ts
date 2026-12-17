// Incident replay (D116): the owner's "Tell this lane" note to L19 of run automate-2026-12-09-005520, 2026-12-16.
//
// Live: the owner sent the AL-660 fix note at 17:06:42Z. Loomwright queued it (event 129620 `lane_note_sent`, ok,
// `NOTE_QUEUED — L19 — note-20261216T170642Z-b707fb41`) 16 s later, under load, and L19 went running at 17:07:00
// (event 129621). The app had given up at its 10 s deadline and said "the kernel took too long", then "The lane is
// working": a delivered note shown as a failure, so the owner would send it again.
// Today: the app sends its own id for the note (`client_note_id`) and, when the answer does not arrive, asks the
// kernel where that note stands. Replayed on the live record with that id on it (the one field today's app adds): the
// kernel reads it as sent, and the same note sent again, with L19 now working, answers with the recorded note and
// launches nothing. The app's side (its deadline, its "Sent" wording) is pinned by the app's own tests.
// The fixture is `fixtures/incidents/2026-12-16-l19-lane-note` (./replay/README.md).
import { afterEach, describe, expect, it } from "vitest";
import * as laneNote from "../src/loomwright/lane-note.js";
import type { TellLaneDeps } from "../src/loomwright/lane-note.js";
import { appendEvent } from "../src/loop/internal.js";
import { cleanUpMoments, liveEvent, loadIncident, momentOf } from "./replay/harness.js";
import type { Moment } from "./replay/harness.js";

const fx = loadIncident("2026-12-16-l19-lane-note");
const RUN = fx.run;
const NOTE = 129620;
/** An id as today's app makes one for a note (a UUID). */
const CID = "3d5f6a1e-9b2c-4e7d-8f10-2a4b6c8d0e1f";

afterEach(cleanUpMoments);

/** Deps whose every outward step counts: a launch here would be the note queued twice. */
function deps(m: Moment) {
  const launches: (readonly string[])[] = [];
  const d: TellLaneDeps = {
    activeInstall: () => {
      launches.push(["activeInstall"]);
      throw new Error("no install in a replay");
    },
    envOf: () => ({}),
    killSwitchEngaged: () => false,
    dataDir: m.dataDir,
    now: () => new Date("2026-12-16T17:07:30.000Z"),
    run: async (_script, args) => {
      launches.push(args);
      return { code: 0, stdout: "", stderr: "" };
    },
    client: "app",
  };
  return { d, launches };
}

describe("incident replay: the L19 note shown as failed though delivered (D116, 2026-12-16 17:06Z)", () => {
  it("the fixture holds the live record: queued, with no id of the app's, and L19 working right after", () => {
    const live = liveEvent(fx, NOTE);
    expect(live).toMatchObject({ kind: "lane_note_sent", by: "owner", client: "app", lane: "L19", ok: true, note_id: "note-20261216T170642Z-b707fb41" });
    expect(String(live.line)).toMatch(/^lane-launch: NOTE_QUEUED — L19 — note-20261216T170642Z-b707fb41 — /);
    expect(live).not.toHaveProperty("client_note_id");
    expect((liveEvent(fx, NOTE + 1).lanes as Record<string, string>).L19).toBe("running");
  });

  it("the kernel reads the delivered note as sent, and a second send of it launches nothing", async () => {
    // Just before the live record, then that record as today's kernel writes it for today's app (its id added).
    const m = momentOf(fx, { cut: NOTE, coordinator: 694 });
    const { kind: _kind, at, ...live } = liveEvent(fx, NOTE);
    appendEvent(m.store, laneNote.LANE_NOTE_EVENT, { sessionId: 694, taskId: null }, { ...live, client_note_id: CID }, at);
    expect(typeof laneNote.laneNoteStatus).toBe("function");
    expect(laneNote.laneNoteStatus(m.store, m.checkout, RUN, "L19", CID)).toEqual({ state: "sent", note_id: live.note_id, line: live.line });
    const { d, launches } = deps(m);
    const again = await laneNote.tellLane(m.store, m.checkout, { parent_run_id: RUN, lane: "L19", note: String(live.note), client_note_id: CID }, d);
    expect(again).toEqual({ ok: true, note_id: live.note_id, line: live.line });
    expect(launches).toEqual([]);
    expect(m.recorded(laneNote.LANE_NOTE_EVENT)).toHaveLength(1);
    // Another lane's read of that id, and an id the kernel never took, are none.
    expect(laneNote.laneNoteStatus(m.store, m.checkout, RUN, "L20", CID)).toEqual({ state: "none" });
    expect(laneNote.laneNoteStatus(m.store, m.checkout, RUN, "L19", "0b7f9a1c-2d3e-4f50-8a6b-7c8d9e0f1a2b")).toEqual({ state: "none" });
    m.close();
  });
});
