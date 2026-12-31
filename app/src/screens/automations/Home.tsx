// The Automations page itself (D326), built to the picture the owner approved on 2026-12-31: a box for Wright, "Yours",
// what can start one, and the ideas.
//
// "Yours" is what works: every playbook that is on or waits for the owner's yes, and every start of its own whose playbook isn't
// off, each with the switch it has in its
// tab and the same kernel routes behind it: off is sent at once, and a playbook goes on only through the approval Wright asks for
// (invariant 3). A row opens everything else there is to do with it (`route.ts`).
//
// Ideas are text (`ideas.ts`). Switching one on makes a draft (`POST /automations/drafts`) that says exactly what the
// card said, then asks Wright for its dry run and its enable, as the owner could from the playbook's own page. No step
// is skipped: without the dry run the kernel refuses the enable, and without the owner's yes nothing is on.
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { AskResponse, AutomationDraftResponse, AutomationStartsResponse, ConnectorsResponse, PlaybookListing, StudioBridge, Trigger } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { ReadSentence } from "../../components/Failure/ReadFailure";
import { useKernelReach } from "../../shell/last-known";
import { useDraft } from "../../shell/navigation";
import { liveStoreFor, useLiveStore, useResource } from "../../store/react";
import { askBodyOf } from "../chat/continuity";
import { handOffComposerText } from "../chat/handoff";
import { WRIGHT, inFlightGuard, navigate, requestComposerFocus, threadHash, write } from "../chat/model";
import { ASK_DRY_RUN_ENABLE_LABEL, dryRunEnableLine, handoffLine, isOn, newestRelevantEventId, pendingEnableApproval, safe, safeBlock, stateOf } from "../playbooks/model";
import { type Notice, type PlaybookActions, PlaybookSwitch, Skeleton, TurnOnNote } from "../playbooks/parts";
import "../playbooks/playbooks.css";
import { useRowKeys } from "../playbooks/PlaybooksScreen";
import { useLastRuns } from "../playbooks/useHistory";
import { setTriggerEnabled } from "../schedules/actions";
import { isPlaybookOff, offlineToggle, toggleOutcome } from "../schedules/model";
import { IdeaSheet, KindSheet } from "./Cards";
import { IDEAS, intentOf, isTimed } from "./ideas";
import type { EventIdea, IdeaChoice, TimedIdea } from "./ideas";
import { kindCards } from "./kinds";
import type { KindId } from "./kinds";
import { PLAYBOOKS_HASH, playbookHash, triggerHash } from "./route";
import { type RowStatus, isRunning, localZone, looseTriggers, needsOwner, playbookStatus, startWords, triggerName, triggerStatus, whoWords } from "./rows";
import { SOURCES, sourceStates } from "./sources";
import type { SourceState } from "./sources";
import { useAnswer } from "./useAnswer";

type Open = { readonly kind: KindId } | { readonly idea: TimedIdea | EventIdea };

/** What the owner's words are handed to Wright as: they fill the composer, and the owner sends them. */
const askLine = (text: string): string => `Set up an automation: ${text}`;

const testLine = (playbook: { readonly id: number; readonly slug: string }): string =>
  `${handoffLine(playbook)}please run its dry run and tell me what it would do. Don't ask for its enable yet.`;

function Row({ name, open, words, does, status, control, opens }: { readonly name: string; readonly open: string; readonly words: string; readonly does?: string; readonly status: RowStatus; readonly control: ReactNode; readonly opens: () => void }) {
  return (
    <div className="auto-row" data-nav-row="" data-testid="automations-row" data-row={open}>
      <button type="button" className="auto-open" data-nav="" data-auto-open={open} onClick={opens}>
        <b>{name}</b>
        <span className="auto-line">
          {words}
          {does === undefined ? null : <span className="auto-quiet">{` · ${does}`}</span>}
        </span>
      </button>
      <span className="auto-status" data-tone={status.tone}>
        {status.text}
      </span>
      {control}
    </div>
  );
}

function ideaNote(idea: TimedIdea | EventIdea, starts: readonly string[] | undefined, sources: Readonly<Record<string, SourceState>>): string | undefined {
  if (!isTimed(idea)) return starts !== undefined && !starts.includes(idea.needsStart) ? "Doesn't work yet" : undefined;
  const needs = idea.needsOneOf ?? [];
  if (needs.length === 0 || needs.some((id) => sources[id] === "ready" || sources[id] === "checking")) return undefined;
  if (needs.some((id) => sources[id] === "not_allowed")) return "Let Wright read it first";
  return `Connect ${needs.map((id) => (id === "email" ? "email" : SOURCES[id].name)).join(" or ")} first`;
}

export function Home({ api }: { readonly api: StudioBridge }) {
  const snapshot = useLiveStore(api);
  const playbooksRead = useResource("playbooks", api);
  const triggersRead = useResource("triggers", api);
  const approvals = useResource("approvals", api)?.data?.approvals;
  const roster = useResource("agents", api)?.data?.agents;
  const { offline } = useKernelReach(api);
  const live = snapshot.connection.state === "live";
  const playbooks = playbooksRead?.data?.playbooks;
  const triggers = triggersRead?.data?.triggers;
  const lastRuns = useLastRuns(api, (playbooks ?? []).map((p) => p.id), newestRelevantEventId(snapshot.eventLog), live);
  const starts = useAnswer<AutomationStartsResponse>(api, "/automations/starts", live)?.sources;
  const sources = sourceStates(useAnswer<ConnectorsResponse>(api, "/connectors", live), roster);
  const kinds = kindCards(starts, sources);
  const model = roster?.find((a) => a.id === WRIGHT)?.model ?? undefined;

  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const ids = useId();
  useRowKeys(root);
  const [text, setText] = useDraft("automations:ask", "");
  const [open, setOpen] = useState<Open | undefined>(undefined);
  const [turnOn, setTurnOn] = useState<number | undefined>(undefined);
  /** What was switched here stays on the page until the owner leaves it, so a row never goes from under its switch. */
  const [touched, setTouched] = useState<readonly string[]>([]);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [cardNotice, setCardNotice] = useState<Notice | undefined>(undefined);
  const [pending, setPending] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ readonly id: number; readonly name: string } | undefined>(undefined);
  const [guard] = useState(inFlightGuard);

  // A card that fills the box closes on it: the dialog gives the focus back to what opened it, then the box takes it.
  const focusBox = useRef(false);
  useEffect(() => {
    if (open !== undefined || !focusBox.current) return;
    focusBox.current = false;
    box.current?.focus();
  }, [open]);

  // The line about what just happened is above the ideas: a press far down the page brings it into view.
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice !== undefined) line.current?.scrollIntoView?.({ block: "nearest" });
  }, [notice]);

  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    await guard.run(async () => {
      setPending(key);
      try {
        await fn();
      } finally {
        setPending(null);
      }
    });
  };
  const toWright = (line: string): void => {
    handOffComposerText(WRIGHT, line);
    navigate(threadHash(WRIGHT));
  };
  const ask = (event: FormEvent): void => {
    event.preventDefault();
    const words = text.trim();
    if (words === "") {
      navigate(threadHash(WRIGHT));
      requestComposerFocus(WRIGHT);
      return;
    }
    setText("");
    toWright(askLine(words));
  };

  // ---- the switches ------------------------------------------------------------------------------
  const turnOff = (playbook: PlaybookListing): void => {
    setTouched((were) => [...were, `p${playbook.id}`]);
    void run(`off:${playbook.id}`, async () => {
      const outcome = await write(api, "/playbooks/:id/off", { id: playbook.id }, undefined, ["playbooks", "triggers"]);
      setNotice(outcome.ok ? undefined : { tone: "danger", text: `Turn off: ${outcome.text}`, report: outcome.failure.report });
      if (outcome.ok) setTurnOn(undefined);
    });
  };
  const failed = (failure: Failure): void => setNotice({ tone: "danger", text: failure.text, report: failure.report });
  const toggle = (id: number, name: string, enabled: boolean, confirmed: boolean): void => {
    if (offline) {
      failed(offlineToggle(enabled));
      return;
    }
    void run(`trigger:${id}`, async () => {
      const outcome = toggleOutcome(await setTriggerEnabled(api, id, enabled, confirmed), confirmed, enabled);
      if (outcome.kind === "confirm") setConfirm({ id, name });
      else if (outcome.kind === "done") {
        setNotice(undefined);
        liveStoreFor(api).refetch("triggers");
      } else failed(outcome.failure);
    });
  };
  const actions: PlaybookActions = {
    offline,
    pending,
    turnOff,
    revealTurnOn: (p) => setTurnOn((now) => (now === p.id ? undefined : p.id)),
    runNow: () => undefined,
    editInEnglish: (p) => toWright(handoffLine(p)),
  };

  // ---- the ideas ---------------------------------------------------------------------------------
  /** The playbook an idea became: the owner may rename it, and then the idea is only an idea again. */
  const madeOf = (idea: TimedIdea | EventIdea): PlaybookListing | undefined => playbooks?.find((p) => p.owning_agent === WRIGHT && p.name === idea.name);
  const openIdea = (idea: TimedIdea | EventIdea): void => {
    setCardNotice(undefined);
    setOpen({ idea });
  };
  const make = (idea: TimedIdea, choice: IdeaChoice, cron: string, then: "switch-on" | "test"): void => {
    if (model === undefined) return;
    void run("idea", async () => {
      setCardNotice(undefined);
      const body = { name: idea.name, intent: intentOf(idea, choice), cron, tz: localZone(), model, token_limit: idea.tokens };
      const made = await write<AutomationDraftResponse>(api, "/automations/drafts", undefined, body, ["playbooks", "triggers"]);
      if (!made.ok) {
        setCardNotice({ tone: "danger", text: made.text, report: made.failure.report });
        return;
      }
      const { playbook } = made.body;
      // It isn't on yet, and stays here while the owner sees it come to be.
      setTouched((were) => [...were, `p${playbook.id}`]);
      const line = then === "switch-on" ? dryRunEnableLine(playbook) : testLine(playbook);
      const asked = await write<AskResponse>(api, "/ask", undefined, askBodyOf({ text: line, agent: WRIGHT }), [`thread:${WRIGHT}`, "messages"]);
      setOpen(undefined);
      setNotice(
        asked.ok
          ? { tone: "ok", text: then === "switch-on" ? `“${idea.name}” is in Yours, and Wright is testing it. Then you get one card to approve, and it is on.` : `“${idea.name}” is in Yours, off. Wright is testing it and tells you in Chat what it would do.` }
          : { tone: "danger", text: `“${idea.name}” is in Yours, off, but its test didn't start: ${asked.text} Open it there and press “${ASK_DRY_RUN_ENABLE_LABEL}”.`, report: asked.failure.report },
      );
    });
  };
  const askAbout = (idea: TimedIdea | EventIdea, choice: IdeaChoice | undefined): void => {
    if (!isTimed(idea)) {
      toWright(idea.ask);
      return;
    }
    const answer = choice?.answer.trim() ?? "";
    const also = choice?.also.trim() ?? "";
    toWright(`${askLine(`“${idea.name}”. ${idea.does}`)}${answer === "" ? "" : ` ${idea.asks?.label} ${answer}.`}${also === "" ? "" : ` ${also}`} What I want different: `);
  };

  // ---- the page ----------------------------------------------------------------------------------
  const now = new Date();
  const error = playbooksRead?.error;
  const loose = looseTriggers(triggers, playbooks ?? []);
  // Only what works, what needs the owner first. What is off or was never switched on is in the tabs, which filter for it.
  const mine = (playbooks ?? [])
    .map((p) => {
      const trigger = triggers?.find((t) => t.id === p.trigger_id);
      const status = playbookStatus(p, trigger, approvals, lastRuns.get(p.id)?.data, now);
      return { p, trigger, status, needs: needsOwner(p, status) };
    })
    .filter(({ p, status }) => isOn(p) || status.tone === "waits" || turnOn === p.id || touched.includes(`p${p.id}`))
    .sort((a, b) => Number(b.needs) - Number(a.needs));
  const looseOn = loose.filter((t) => isRunning(t, playbooks) || touched.includes(`t${t.id}`));
  const goTo = (hash: string) => (): void => navigate(hash);
  let yours: ReactNode;
  if (playbooks === undefined) {
    yours =
      error === undefined ? (
        <Skeleton rows={2} what="your automations" testId="automations-loading" />
      ) : (
        <div className="pb-fail" role="alert" data-testid="automations-error">
          <ReadSentence latest={error} step={{ action: "Read your automations", request: "GET /playbooks" }} down="The kernel is not reachable, so your automations can't load.">
            {(why) => <p>{`${why} Nothing was changed.`}</p>}
          </ReadSentence>
          <Button variant="secondary" size="row" onClick={() => liveStoreFor(api).refetch("playbooks")}>
            Try again
          </Button>
        </div>
      );
  } else if (playbooks.length === 0 && loose.length === 0 && triggers !== undefined) {
    yours = (
      <p className="auto-none" data-testid="automations-empty">
        Nothing yet. Tell Wright what you want, or switch on an idea below.
      </p>
    );
  } else if (mine.length === 0 && looseOn.length === 0) {
    yours = (
      <p className="auto-none" data-testid="automations-quiet">
        Nothing is on. What is off is under Playbooks.
      </p>
    );
  } else {
    yours = (
      <ul className="auto-box" data-nav-group="" data-testid="automations-yours" aria-labelledby={`${ids}-yours`}>
        {mine.map(({ p, trigger, status }) => {
          const who = whoWords(p.owning_agent, roster);
          // The starts haven't been read: say nothing about this one's, not that it has none.
          const words = trigger === undefined && p.trigger_id !== null ? "Its start couldn't be read" : startWords(trigger, now);
          return (
            <li key={`p${p.id}`} className="auto-item">
              <Row
                  name={safe(p.name)}
                  open={`playbook-${p.id}`}
                  words={trigger === undefined && p.trigger_id !== null && triggers === undefined && triggersRead?.error === undefined ? "…" : words}
                  does={`${who === undefined ? "" : `${who}: `}${safeBlock(p.intent).split("\n")[0] ?? ""}`}
                  status={status}
                  opens={goTo(playbookHash(p.id))}
                  control={<PlaybookSwitch playbook={p} actions={actions} />}
              />
              {turnOn === p.id && stateOf(p) !== "on" ? <TurnOnNote playbook={p} approval={pendingEnableApproval(approvals, p)} actions={actions} /> : null}
            </li>
          );
        })}
        {looseOn.map((t) => {
          const name = triggerName(t, playbooks);
          return (
            <li key={`t${t.id}`} className="auto-item">
              <Row
                  name={name}
                  open={`trigger-${t.id}`}
                  words={startWords(t, now)}
                  status={triggerStatus(t, isPlaybookOff(t.playbook, playbooks), now)}
                  opens={goTo(triggerHash(t.id))}
                  control={
                    <button
                      type="button"
                      role="switch"
                      className="pb-switch"
                      aria-checked={t.enabled}
                      aria-label={`${name} is ${t.enabled ? "on" : "off"}`}
                      aria-busy={pending === `trigger:${t.id}` ? "true" : undefined}
                      disabled={offline || pending !== null}
                      onClick={() => {
                        setTouched((were) => [...were, `t${t.id}`]);
                        toggle(t.id, name, !t.enabled, false);
                      }}
                    />
                  }
              />
            </li>
          );
        })}
      </ul>
    );
  }

  const openKind = open !== undefined && "kind" in open ? kinds.find((k) => k.id === open.kind) : undefined;
  return (
    <div className="automations" ref={root} data-testid="screen-automations" data-offline={offline ? "true" : undefined}>
      <p className="auto-quiet">When something happens, someone on your team does what you asked for.</p>
      <form className="auto-ask" onSubmit={ask}>
        <input ref={box} className="auto-ask-input" type="text" aria-label="Tell Wright what should happen, and when" placeholder="Tell Wright what should happen, and when" maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} />
        <Button variant="primary" type="submit" disabled={offline} title={offline ? "Needs the kernel" : undefined}>
          Ask Wright
        </Button>
      </form>
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p ref={line} className="pb-notice" data-tone={notice.tone} role={notice.tone === "danger" ? "alert" : "status"} data-testid="automations-notice">
            {notice.text}
          </p>
        </FailureLine>
      )}

      <section aria-labelledby={`${ids}-yours`}>
        <div className="auto-head">
          <h2 id={`${ids}-yours`}>Yours</h2>
          <span className="pb-spacer" />
          {playbooks === undefined || playbooks.length === 0 ? null : (
            <Button variant="ghost" size="row" onClick={goTo(PLAYBOOKS_HASH)}>
              {`All playbooks, ${playbooks.length}`}
            </Button>
          )}
        </div>
        {yours}
        {playbooks !== undefined && triggers === undefined && triggersRead?.error !== undefined ? (
          <p className="auto-none" role="alert">
            {`What starts them couldn't be read, so something may be missing here. `}
            <Button variant="ghost" size="row" onClick={() => liveStoreFor(api).refetch("triggers")}>
              Try again
            </Button>
          </p>
        ) : null}
      </section>

      <section aria-labelledby={`${ids}-kinds`}>
        <div className="auto-head">
          <h2 id={`${ids}-kinds`}>What can start one</h2>
        </div>
        <ul className="auto-grid">
          {kinds.map((k) => (
            <li key={k.id}>
              <button type="button" className="auto-kind" aria-haspopup="dialog" data-testid={`automations-kind-${k.id}`} onClick={() => setOpen({ kind: k.id })}>
                <span>
                  {k.name}
                  {k.none === true && starts !== undefined ? <span className="auto-need">Not by itself yet</span> : null}
                </span>
                <span className="auto-info" aria-hidden="true">
                  i
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby={`${ids}-ideas`}>
        <div className="auto-head">
          <h2 id={`${ids}-ideas`}>Ideas</h2>
          <span className="auto-quiet">Off until you switch one on. You can change everything.</span>
        </div>
        <ul className="auto-grid">
          {IDEAS.map((idea) => {
            const made = madeOf(idea);
            const on = made !== undefined && isOn(made);
            const note = made === undefined ? ideaNote(idea, starts, sources) : on ? undefined : "In Yours, not on yet";
            const press = (): void => {
              if (made === undefined) openIdea(idea);
              else navigate(playbookHash(made.id));
            };
            return (
              <li key={idea.id} className="auto-idea" data-testid={`automations-idea-${idea.id}`}>
                <button type="button" className="auto-idea-open" aria-haspopup={made === undefined ? "dialog" : undefined} onClick={press}>
                  <b>{idea.name}</b>
                  <span className="auto-quiet">{idea.says}</span>
                  {note === undefined ? null : <span className="auto-need">{note}</span>}
                </button>
                <button
                  type="button"
                  role="switch"
                  className="pb-switch"
                  aria-checked={on}
                  aria-label={`The idea ${idea.name} is ${on ? "on" : "off"}`}
                  disabled={playbooks === undefined || (on && (offline || pending !== null))}
                  onClick={() => (on && made !== undefined ? turnOff(made) : press())}
                />
              </li>
            );
          })}
        </ul>
      </section>

      {openKind === undefined ? null : (
        <KindSheet
          kind={openKind}
          onTry={(example) => {
            setText(example);
            focusBox.current = true;
            setOpen(undefined);
          }}
          onIntegrations={goTo("#/integrations")}
          onClose={() => setOpen(undefined)}
        />
      )}
      {open !== undefined && "idea" in open ? (
        <IdeaSheet
          key={open.idea.id}
          idea={open.idea}
          sources={sources}
          canStart={!isTimed(open.idea) && starts?.includes(open.idea.needsStart) === true}
          model={model}
          offline={offline}
          busy={pending === "idea"}
          notice={cardNotice}
          onMake={make}
          onAsk={askAbout}
          onIntegrations={goTo("#/integrations")}
          onClose={() => setOpen(undefined)}
        />
      ) : null}
      {confirm === undefined ? null : (
        <Dialog
          kind="decision"
          title="Turn on and fire now?"
          description={
            <>
              <b>{confirm.name}</b> was set for a moment that has passed. Turning it on would fire it at once.
            </>
          }
          action={{
            label: "Turn on and fire now",
            onAction: () => {
              setConfirm(undefined);
              toggle(confirm.id, confirm.name, true, true);
            },
          }}
          onCancel={() => setConfirm(undefined)}
        />
      )}
    </div>
  );
}
