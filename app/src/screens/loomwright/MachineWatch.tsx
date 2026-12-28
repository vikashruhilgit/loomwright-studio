// D70: the one Studio-wide "Watch this machine" switch, on the Loomwright overview beside Update Loomwright (one setting
// per machine, not per project: one crossing makes at most one wake and one set of cards, whatever the number of saved
// projects). Off by default; it names one crew member as the watcher. Naming one grants nothing by itself (owner's
// ruling 4, D22): the panel first shows the watcher's charter change (the one added tool), and on the owner's go the
// kernel asks Wright to draft exactly that change, which the owner approves in Approvals; only then does the kernel wake
// the watcher, once per crossing of the owner's hold rule. Turning it off, or naming another, stops the former watcher's
// wakes and removes its tool the same visible way. Limits are tokens and sessions, never dollars (D24). Every kernel
// string renders as React text only.
import { useState } from "react";
import type { MachineWatchResponse, RosterEntry, StudioBridge } from "../../api/contract";
import { WRIGHT_ID } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readMachineWatch, send, setMachineWatch, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { Note, ReadNote, SettingRow } from "./parts";
import { useDraft } from "../../shell/navigation";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The tool as the owner reads it: its short name. */
export const toolName = (tool: string): string => tool.replace(/^mcp__kernel__/, "");

/** The switch's help: what it does, what it never does, and what each wake costs. */
export const WATCH_HELP =
  "Off unless you switch it on. One watcher for this machine, whatever the number of projects. While on, Studio wakes the crew member you name once each time the machine crosses your hold rule, and not again until the machine is back below it; with no rule set, it never wakes. The watcher can only propose: hold or release a run, stop a lane, kill a named process, or clean up a janitor row. Each proposal is a card only you decide. Automatic holds and releases come only from your rule, through Loomwright. Each wake costs a session of the watcher: it counts against its tokens per day and sessions at once, and on an API key that is real spend.";

type Link = { readonly href: string; readonly label: string };

const approvalLink = (id: number | null, what: string): Link | undefined => (id === null ? undefined : { href: `#/approvals/${id}`, label: `Review ${what} in Approvals (#${id})` });

/**
 * The state line, in words, and the approval link when a charter change waits for the owner. D139: short, since the
 * picker beside it names the watcher; the tool and the wake rule are in About.
 */
export function watchLine(v: MachineWatchResponse, nameOf: (id: string) => string = safe): { readonly text: string; readonly link?: Link } {
  const watcher = v.watcher === null ? "" : nameOf(v.watcher);
  const link = approvalLink(v.pending_approval, "the charter change");
  switch (v.state) {
    case "watching":
      return { text: `${watcher} is woken once per crossing of your hold rule.` };
    case "awaiting_approval":
      return link === undefined
        ? { text: `On, but not watching yet: Wright has been asked to draft ${watcher}'s charter change; it appears in Approvals for you to approve.` }
        : { text: `On, but not watching yet: ${watcher}'s charter change waits for your approval.`, link };
    case "off":
      // The picker reads "Off: nobody watches", so the line says nothing more about it.
      return { text: "" };
  }
}

/** D139: the hold rule in a few words, for the status line; `ruleLine` says it in full, in About. */
export function ruleShort(v: MachineWatchResponse): string {
  if (v.rule === null) return "No hold rule is set.";
  const crossing = v.crossing === null ? "" : v.crossing.latched ? ` Crossed at ${timeText(v.crossing.at)}; not back below it yet.` : ` Last crossed at ${timeText(v.crossing.at)}.`;
  return `Hold rule: ${safe(v.rule)}.${crossing}`;
}

/** A line per former watcher that still holds the tool, with its removal's approval link. */
export function holderLines(v: MachineWatchResponse, nameOf: (id: string) => string = safe): { readonly text: string; readonly link?: Link }[] {
  const tool = toolName(v.tool);
  return v.holders.map((h) => {
    if (!h.holds) {
      const request = approvalLink(h.pending_approval, "the request");
      const text = `A request to add ${tool} to ${nameOf(h.agent)}'s charter is pending, but ${nameOf(h.agent)} is not the watcher: deny it in Approvals.`;
      return request === undefined ? { text } : { text, link: request };
    }
    const link = approvalLink(h.pending_approval, "the removal");
    return link === undefined
      ? { text: `${nameOf(h.agent)} still holds ${tool}; Wright has been asked to draft the change that removes it, for you to approve. It is not woken for the machine.` }
      : { text: `The change that removes ${tool} from ${nameOf(h.agent)}'s charter waits for your approval; it is not woken for the machine.`, link };
  });
}

/** The owner's rule line. */
export function ruleLine(v: MachineWatchResponse): string {
  if (v.rule === null) return "No hold rule is set for this machine, so the watcher is never woken. The rule is yours to set, per machine; Studio sets none.";
  const crossing = v.crossing === null ? "" : v.crossing.latched ? ` The machine crossed it at ${timeText(v.crossing.at)} and is not back below it yet.` : ` Last crossed at ${timeText(v.crossing.at)}; back below it since.`;
  return `Your hold rule: ${safe(v.rule)}.${crossing}`;
}

function LineWithLink({ line, testId, className }: { readonly line: { readonly text: string; readonly link?: Link }; readonly testId: string; readonly className?: string }) {
  return (
    <p className={className} data-testid={testId}>
      {line.text}
      {line.link === undefined ? null : (
        <>
          {" "}
          <a href={line.link.href} data-testid={`${testId}-link`}>
            {line.link.label}
          </a>
        </>
      )}
    </p>
  );
}

/** The picker's value for "nobody watches". A crew member's id is never empty. */
const OFF = "";

export function MachineWatch({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const { read, reload } = usePolledRead("machine-watch", () => readMachineWatch(api), () => false, pollMs);
  const roster = usePolledRead("machine-watch-roster", () => send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }), () => false, pollMs);
  const view = read.lastOk;
  // The owner's pick in the one picker: a crew member's id, OFF, or null for "what is stored".
  const [picked, setPicked] = useDraft<string | null>("machine-watch:picked", null);
  // The change the owner is confirming: a crew member's id to name, or null to turn off.
  const [confirming, setConfirming] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const help = (v: MachineWatchResponse | undefined) => (
    <>
      <p data-testid="loomwright-watch-help">{WATCH_HELP}</p>
      {v === undefined ? null : <p data-testid="loomwright-watch-rule">{ruleLine(v)}</p>}
      {v === undefined ? null : <p>{`The watcher proposes with ${toolName(v.tool)}, the one tool its charter gains.`}</p>}
    </>
  );
  if (view === undefined) {
    const latest = read.latest;
    return (
      <SettingRow title="Watch this machine" testId="loomwright-watch" status={<ReadNote testId="loomwright-watch-state" latest={latest} reading="Reading the machine watch…" failed="The machine watch can't be read" route="GET /loomwright/machine-watch" />} about={help(undefined)} />
    );
  }
  // Wright is never the watcher (the kernel refuses it); every other crew member is offered and the kernel checks it.
  const crew = (roster.read.lastOk?.agents ?? []).filter((a) => a.id !== WRIGHT_ID);
  const nameOf = (id: string): string => safe(crew.find((a) => a.id === id)?.display_name ?? id);
  const stored = view.watcher ?? OFF;
  const choice = picked !== null && (picked === OFF || crew.some((a) => a.id === picked)) ? picked : stored;
  const changed = choice !== stored && confirming === undefined;
  const tool = toolName(view.tool);
  const save = async (watcher: string | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setMachineWatch(api, watcher);
    setBusy(false);
    setConfirming(undefined);
    setPicked(null);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Choose who watches this computer", request: "PUT /loomwright/machine-watch", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    reload();
  };
  const line = watchLine(view, nameOf);
  const noCrew = crew.length === 0 && roster.read.lastOk !== undefined && view.watcher === null;
  return (
    <SettingRow
      title="Watch this machine"
      testId="loomwright-watch"
      state={view.state}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-watch-line">
          {[line.text, ruleShort(view)].filter((t) => t !== "").join(" ")}
          {line.link === undefined ? null : (
            <>
              {" "}
              <a href={line.link.href} data-testid="loomwright-watch-line-link">
                {line.link.label}
              </a>
            </>
          )}
        </p>
      }
      control={
        <SelectField label="Watcher" value={choice} disabled={busy || confirming !== undefined} onChange={(e) => setPicked(e.target.value === stored ? null : e.target.value)} data-testid="loomwright-watch-pick">
          <option value={OFF}>Off: nobody watches</option>
          {crew.map((a) => (
            <option key={a.id} value={a.id}>
              {`${safe(a.display_name)}${a.status === "active" ? "" : ` (${safe(a.status)})`}`}
            </option>
          ))}
        </SelectField>
      }
      actionShown={changed}
      action={
        choice === OFF ? (
          <Button variant="primary" disabled={busy || !changed} onClick={() => setConfirming(null)} data-testid="loomwright-watch-off">
            Turn off
          </Button>
        ) : (
          <Button variant="primary" disabled={busy || !changed} onClick={() => setConfirming(choice)} data-testid="loomwright-watch-name">
            {view.watcher === null ? "Turn on" : "Change"}
          </Button>
        )
      }
      about={help(view)}
    >
      {holderLines(view, nameOf).map((h, i) => (
        <LineWithLink key={view.holders[i]?.agent ?? i} line={h} testId="loomwright-watch-holder" />
      ))}
      {noCrew ? <Note testId="loomwright-watch-none">No crew member to name yet. Ask Wright to draft one.</Note> : null}
      {confirming === undefined ? null : (
        <div className="loomwright-setting-confirm" role="group" aria-label="Charter change" data-testid="loomwright-watch-confirm">
          <p data-testid="loomwright-watch-change">
            {confirming === null
              ? `Turning this off stops the wakes now, and Studio asks Wright to draft the change that removes ${tool} from ${nameOf(view.watcher ?? "")}'s charter, which you approve in Approvals.`
              : `Naming ${nameOf(confirming)} the watcher changes its charter: it adds the tool ${tool} (the job "Watch this machine") and nothing else. Studio asks Wright to draft that change, and it is granted only when you approve it in Approvals. Until then ${nameOf(confirming)} is not woken for the machine.${view.watcher === null ? "" : ` ${nameOf(view.watcher)} stops being woken now, and Wright drafts the change that removes its tool.`}`}
          </p>
          <div className="loomwright-ready-foot">
            <Button size="row" variant="primary" loading={busy} onClick={() => void save(confirming)} data-testid="loomwright-watch-confirm-go">
              {confirming === null ? "Turn off" : "Name the watcher and ask for the charter change"}
            </Button>
            <Button
              size="row"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setConfirming(undefined);
                setPicked(null);
              }}
              data-testid="loomwright-watch-confirm-cancel"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-watch-problem" />
    </SettingRow>
  );
}
