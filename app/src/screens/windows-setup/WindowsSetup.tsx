// The first start on a Windows PC, in place of the whole window until Studio's kernel runs
// (docs/design/evidence/windows-first-start). The main process does the steps and says where it is (`electron/setup/`);
// here are the pages. Each has one thing to do, or none while Windows works.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { SetupBridge, SetupState, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureInfo } from "../../components/Failure/Failure";
import { keepFailure } from "../../components/Failure/failure-log";
import { timeText } from "../../components/format";
import { Accounts } from "./Accounts";
import { Heading, MarkSign } from "./parts";
import { type Row, blockWords, pcRows, stopWords } from "./words";
import "./windows-setup.css";

const TURN_ON = "Turn on Linux on Windows";
const RESTART = "Restart the PC";
const PUT_IN = "Put in Studio's Linux";
const KERNEL: Pick<Row, "title" | "note"> = { title: "Start Wright's kernel", note: "It runs in the background, also when this window is closed." };

function Rows({ rows, percent }: { readonly rows: readonly Row[]; readonly percent?: number | undefined }) {
  return (
    <ul className="wset-card">
      {rows.map((row, i) => (
        <li key={row.title} className="wset-row">
          <MarkSign mark={row.mark} n={i + 1} />
          <div>
            <strong>{row.title}</strong>
            {row.note === undefined ? null : <small>{row.note}</small>}
            {row.mark === "now" && percent !== undefined ? (
              <div className="wset-bar" role="progressbar" aria-label={row.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                <i style={{ width: `${percent}%` }} />
              </div>
            ) : null}
          </div>
          <span className="wset-value">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** `*Recovery*` in a sentence is what to look for on the screen. */
const withNames = (text: string): ReactNode => text.split("*").map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part));

function List({ title, steps }: { readonly title: string; readonly steps: readonly string[] }) {
  return (
    <div>
      <h2>{title}</h2>
      <ol>
        {steps.map((step) => (
          <li key={step}>{withNames(step)}</li>
        ))}
      </ol>
    </div>
  );
}

const PUTS_IN = "*Studio puts in its own Linux.* It can't open your Windows files. Any other Linux you have stays as it is.";
const ASKS = "*Windows asks for an administrator.* Studio itself never becomes one.";

type PageState = Exclude<SetupState, { readonly step: "none" | "accounts" }>;

function Page({ state, press }: { readonly state: PageState; readonly press: SetupBridge["press"] }) {
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const long = state.step === "turning_on" ? state.long : undefined;
  // A new page is read out from its title. The copy's figures are not a new page.
  useEffect(() => {
    if (first.current) first.current = false;
    else title.current?.focus();
  }, [state.step, long !== undefined]);

  const failure = state.step === "failed" ? state.failure : undefined;
  useEffect(() => {
    // The kernel takes it once it runs.
    if (failure !== undefined) keepFailure(stopWords(failure).report);
  }, [failure]);

  const heading = (words: string, lead: ReactNode): ReactNode => <Heading ref={title} words={words} lead={lead} />;
  const button = (words: string, action: Parameters<SetupBridge["press"]>[0], main = false): ReactNode => (
    <Button variant={main ? "primary" : "secondary"} onClick={() => void press(action)}>
      {words}
    </Button>
  );
  const acts = (...children: readonly ReactNode[]): ReactNode => <div className="wset-acts">{children.map((child, i) => <span key={i}>{child}</span>)}</div>;
  const note = (words: string): ReactNode => <span className="wset-note">{words}</span>;

  switch (state.step) {
    case "checking":
      return (
        <>
          {heading("Looking at this PC", "Studio looks for what it needs. This changes nothing.")}
          <Rows rows={[{ mark: "now", title: "Windows, memory, free space and Linux on Windows" }]} />
        </>
      );
    case "ready": {
      const { pc, refused } = state;
      const lead = { off: "That part of Windows is still off here.", old: "That part of Windows is on here, but too old for Studio.", on: "Windows is ready for it." }[pc.linux as "off" | "old" | "on"];
      return (
        <>
          {heading("Set up Studio on this PC", `Wright and the crew work in a small Linux of their own, which Windows runs. ${lead}`)}
          {refused ? (
            <p className="wset-refused" role="status">
              An administrator didn't say yes in Windows, so nothing has changed. You can start again whenever you like.
            </p>
          ) : null}
          <Rows rows={pcRows(pc)} />
          <List
            title="If you say yes"
            steps={
              pc.linux === "on"
                ? [PUTS_IN, "*Wright's kernel starts.* It runs in the background, also when this window is closed."]
                : pc.linux === "old"
                  ? [ASKS, "*Windows updates the part.* It comes from Microsoft, so you need the internet.", PUTS_IN]
                  : [ASKS, "*Windows turns the part on.* It comes from Microsoft, so you need the internet.", "*You restart the PC.* Studio then opens by itself and goes on.", PUTS_IN]
            }
          />
          {acts(button(refused ? "Ask again" : "Set up this PC", "go", true), ...(refused ? [] : [note("Nothing on this PC has changed yet.")]))}
        </>
      );
    }
    case "blocked": {
      const words = blockWords(state.why, state.pc);
      return (
        <>
          {heading(words.title, words.lead)}
          {state.pc === null ? null : <Rows rows={pcRows(state.pc, state.why)} />}
          {words.how === undefined ? null : <List {...words.how} />}
          {acts(...(words.help === undefined ? [] : [button(words.help, "help", true)]), button("Check again", "check", words.help === undefined), note("Looking changes nothing on this PC."))}
        </>
      );
    }
    case "turning_on": {
      const what = state.update ? "Update Linux on Windows" : TURN_ON;
      const later: readonly Row[] = [...(state.update ? [] : [{ mark: "next", title: RESTART } as const]), { mark: "next", title: PUT_IN }];
      if (long !== undefined) {
        const looked = long.looked === null ? undefined : timeText(new Date(long.looked), { hour: "2-digit", minute: "2-digit" });
        return (
          <>
            {state.asking
              ? heading("Windows still waits for a yes", "Windows' question may be behind this window, or a shield in the taskbar. Studio goes on by itself once it is answered.")
              : heading("This takes longer than usual", "Windows may still be at it, so Studio stops nothing and goes on by itself when Windows is done.")}
            <Rows rows={[{ mark: "now", title: what, note: looked === undefined ? "Windows hasn't said that it is done." : `Studio looked at ${looked}: not on yet.` }, ...later]} />
            <List
              title="What you can do"
              steps={[
                ...(state.asking ? ["*Look for the shield* in the taskbar, and answer it."] : ["*Look at the internet connection.* The part comes from Microsoft.", "*Wait a little more* if the connection is slow."]),
                "*Restart the PC* if it stays like this. Save your work in your other apps first, and then open Studio again.",
              ]}
            />
            {acts(button("Check again", "check", true), note("Looking changes nothing on this PC."))}
          </>
        );
      }
      return state.asking ? (
        <>
          {heading("Waiting for your yes in Windows", "Windows is asking whether its own Linux part may make changes. The question may be behind this window.")}
          <Rows rows={[{ mark: "now", title: what, note: "Waiting for an administrator." }, ...later]} />
          {acts(note("If you say no there, nothing changes and you can start again here."))}
        </>
      ) : (
        <>
          {heading(state.update ? "Windows is updating the part" : "Windows is turning the part on", "It comes from Microsoft over the internet. This can take a few minutes.")}
          <Rows rows={[{ mark: "now", title: what, note: "Windows is doing this itself and doesn't say how far it is." }, ...later]} />
          {acts(note("Leave the PC on until this is done."))}
        </>
      );
    }
    case "restart":
      return (
        <>
          {heading("Restart the PC to go on", "Linux on Windows is in. Windows needs a restart before it can be used. Save your work in your other apps first.")}
          {state.refused ? (
            <p className="wset-refused" role="alert">
              Windows didn't restart. Restart the PC from the Start menu instead.
            </p>
          ) : null}
          <Rows
            rows={[
              { mark: "ok", title: TURN_ON, value: "Done" },
              { mark: "attention", title: RESTART, note: "Studio opens by itself when you sign in again, and goes on from here." },
              { mark: "next", title: PUT_IN },
            ]}
          />
          {acts(button("Restart now", "restart", true), button("Later", "later"))}
        </>
      );
    case "linux":
    case "kernel": {
      const copying = state.step === "linux";
      return (
        <>
          {heading(copying ? "Putting in Studio's Linux" : "Starting Wright's kernel", copying ? "This is where Wright, the crew and your projects live. It comes with Studio, so nothing is downloaded." : "Studio's Linux is in. The kernel answers in a moment.")}
          <Rows
            percent={copying ? state.percent : undefined}
            rows={[
              { mark: "ok", title: "Linux on Windows", value: "On" },
              copying ? { mark: "now", title: "Studio's Linux", note: "Copying the files", value: `${state.percent}%` } : { mark: "ok", title: "Studio's Linux", value: "In" },
              { ...KERNEL, mark: copying ? "next" : "now" },
            ]}
          />
          {copying ? acts(note("If you quit Studio now, this step starts again next time.")) : null}
        </>
      );
    }
    case "failed": {
      const { at, why } = state.failure;
      const words = stopWords(state.failure);
      const linuxRow: Row = at === "kernel" ? { mark: "ok", title: "Studio's Linux", value: "In" } : at === "linux" ? { mark: "bad", title: "Studio's Linux", value: "Not in" } : { mark: "next", title: PUT_IN };
      return (
        <>
          {heading(words.title, at === "turn_on" ? "Windows didn't finish its part. You can try as often as you need." : "The steps before this one are done and stay done.")}
          <div className="wset-fail">
            <p role="alert">
              <b>{words.what}</b> {words.todo}
            </p>
            <FailureInfo key={words.report.at} report={words.report} />
          </div>
          <Rows
            rows={[
              at === "turn_on" ? { mark: "bad", title: "Linux on Windows", value: "Not ready" } : { mark: why === "virtualization" ? "attention" : "ok", title: "Linux on Windows", value: "On" },
              linuxRow,
              { ...KERNEL, mark: at === "kernel" ? "bad" : "next" },
            ]}
          />
          {acts(button("Try again", "go", true))}
        </>
      );
    }
  }
}

const inLinux = (state: SetupState): boolean => state.step === "linux" || state.step === "kernel" || (state.step === "failed" && state.failure.at !== "turn_on");

/** The setup's own window, or `children` once there is nothing to set up. On the Mac it is `children` alone. */
export function WindowsSetup({ api, children }: { readonly api: StudioBridge; readonly children: ReactNode }) {
  return api.setup === undefined ? children : <Gate api={api} setup={api.setup}>{children}</Gate>;
}

function Gate({ api, setup, children }: { readonly api: StudioBridge; readonly setup: SetupBridge; readonly children: ReactNode }) {
  const [state, setState] = useState<SetupState>();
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
    <div className="wset" data-testid="windows-setup" data-step={state?.step}>
      <header className="titlebar">
        <span className="wset-logo" aria-hidden="true" />
        <span className="wset-name">Loomwright Studio</span>
      </header>
      <main className="wset-page">
        {state === undefined ? null : (
          <div className="wset-col">
            <ol className="wset-where" aria-label="Setting up">
              <li aria-current={inLinux(state) || state.step === "accounts" ? undefined : "step"}>This PC</li>
              <li aria-current={inLinux(state) ? "step" : undefined}>Studio's Linux</li>
              <li aria-current={state.step === "accounts" ? "step" : undefined}>Your accounts</li>
            </ol>
            {state.step === "accounts" ? <Accounts api={api} onDone={() => void setup.press("open")} /> : <Page state={state} press={setup.press} />}
          </div>
        )}
      </main>
    </div>
  );
}
