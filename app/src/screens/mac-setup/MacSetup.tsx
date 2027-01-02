// The first start on a Mac with a Studio from a DMG (D344), in place of the whole window until the kernel runs. The main
// process does the steps and says where it is (`electron/setup/mac-setup.ts`); here are the pages, with the same parts as
// on Windows. In any other Studio it is `children` alone.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { StudioBridge } from "../../api/contract";
import type { MacSetupAction, MacSetupBridge, MacSetupState } from "../../api/mac-setup";
import { Button } from "../../components/Button/Button";
import { FailureInfo } from "../../components/Failure/Failure";
import { keepFailure } from "../../components/Failure/failure-log";
import { Heading, List, Rows } from "../windows-setup/parts";
import "../windows-setup/windows-setup.css";
import { Missing } from "./Missing";
import { COPY, START, macRows, stopWords } from "./words";

type PageState = Exclude<MacSetupState, { readonly step: "none" | "missing" }>;

function Page({ state, press }: { readonly state: PageState; readonly press: MacSetupBridge["press"] }) {
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // A new page is read out from its title. Copying and starting are one page.
  const page = state.step === "starting" ? "copying" : state.step;
  useEffect(() => {
    if (first.current) first.current = false;
    else title.current?.focus();
  }, [page]);
  const failure = state.step === "failed" ? state.failure : undefined;
  useEffect(() => {
    // The kernel takes it once it runs.
    if (failure !== undefined) keepFailure(stopWords(failure).report);
  }, [failure]);

  const heading = (words: string, lead: ReactNode): ReactNode => <Heading ref={title} words={words} lead={lead} />;
  const button = (words: string, action: MacSetupAction, main = false): ReactNode => (
    <Button variant={main ? "primary" : "secondary"} onClick={() => void press(action)}>
      {words}
    </Button>
  );

  switch (state.step) {
    case "checking":
      return (
        <>
          {heading("Looking at this Mac", "This changes nothing.")}
          <Rows rows={[{ mark: "now", title: "macOS and free space" }]} />
        </>
      );
    case "move":
      return (
        <>
          {heading("Drag Studio to Applications first", state.from === "disk" ? "Studio was opened from the disk file. It can't set itself up from there." : "Studio was opened from another folder, such as Downloads. It can't set itself up from there.")}
          <List title="What to do" steps={["*Quit Studio.*", "*Open the disk file again* and drag Loomwright Studio onto Applications.", "*Open Studio from Applications.*"]} />
          <div className="wset-acts">
            {button("Quit Studio", "quit", true)}
            <span className="wset-note">Nothing on this Mac has changed.</span>
          </div>
        </>
      );
    case "ready":
      return (
        <>
          {state.space
            ? heading("Set up Studio on this Mac", "Wright and the crew work in a part of Studio that runs in the background. It isn't on this Mac yet.")
            : heading("Not enough free space", "Make some room on this Mac, then look again. Nothing has changed yet.")}
          <Rows rows={macRows(state.mac, state.space)} />
          {state.space ? (
            <List
              title="If you say yes"
              steps={[
                "*Studio copies its background part* to a folder of its own in your home folder, called .loomwright-studio.",
                "*It starts now, and each time you log in.* It goes on when you close Studio's window.",
                "*macOS may say that a background item was added.* That is this one.",
              ]}
            />
          ) : null}
          <div className="wset-acts">
            {state.space ? button("Set up this Mac", "go", true) : button("Check again", "check", true)}
            <span className="wset-note">{state.space ? "Nothing on this Mac has changed yet. Studio downloads nothing for this." : "Looking changes nothing on this Mac."}</span>
          </div>
        </>
      );
    case "copying":
    case "starting": {
      const copying = state.step === "copying";
      return (
        <>
          {heading("Setting up Studio", "This can take a few minutes.")}
          <Rows
            percent={copying ? state.percent : undefined}
            rows={[
              copying ? { mark: "now", title: COPY, value: `${state.percent}%` } : { mark: "ok", title: COPY },
              copying ? { mark: "next", title: START } : { mark: "now", title: START, note: "Waiting for its first answer." },
            ]}
          />
        </>
      );
    }
    case "failed": {
      const words = stopWords(state.failure);
      const started = state.failure.why === "start";
      return (
        <>
          {heading(words.title, words.lead)}
          <Rows rows={[{ mark: started ? "ok" : "bad", title: COPY }, { mark: started ? "bad" : "next", title: START }]} />
          <div className="wset-fail">
            <p role="alert">{words.todo}</p>
            <FailureInfo key={words.report.at} report={words.report} />
          </div>
          <div className="wset-acts">
            {state.failure.why === "damaged" ? null : button("Try again", "go", true)}
            {button("Quit Studio", "quit", state.failure.why === "damaged")}
          </div>
        </>
      );
    }
  }
}

export function MacSetup({ api, children }: { readonly api: StudioBridge; readonly children: ReactNode }) {
  return api.macSetup === undefined ? children : <Gate api={api} setup={api.macSetup}>{children}</Gate>;
}

function Gate({ api, setup, children }: { readonly api: StudioBridge; readonly setup: MacSetupBridge; readonly children: ReactNode }) {
  const [state, setState] = useState<MacSetupState>();
  useEffect(() => {
    let here = true;
    // What is told while the first answer is on its way is newer than that answer.
    let told = false;
    const stop = setup.onState((next) => {
      told = true;
      setState(next);
    });
    setup.get().then(
      (now) => here && !told && setState(now),
      // The window then opens as always and says itself what it can't reach.
      () => here && !told && setState({ step: "none" }),
    );
    return () => {
      here = false;
      stop();
    };
  }, [setup]);

  if (state?.step === "none") return children;
  return (
    <div className="wset" data-testid="mac-setup" data-step={state?.step}>
      <header className="titlebar">
        <span className="wset-logo" aria-hidden="true" />
        <span className="wset-name">Loomwright Studio</span>
      </header>
      <main className="wset-page">
        {state === undefined ? null : <div className="wset-col">{state.step === "missing" ? <Missing api={api} tools={state.tools} press={setup.press} /> : <Page state={state} press={setup.press} />}</div>}
      </main>
    </div>
  );
}
