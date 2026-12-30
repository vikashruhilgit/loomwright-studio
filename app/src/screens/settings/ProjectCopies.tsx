// Studio's own copies of the owner's projects, on a Windows PC (D267): each project GitHub lets Studio see, with Copy, how
// far a copy is, and Stop. The kernel makes the copy and goes on without this window. Shown in the first start
// (`../windows-setup/Accounts.tsx`) and in Settings, Workspaces.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectCopiesResponse, ProjectCopy, ProjectCopyResponse, ProjectCopyStop, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import type { Failure, FailureReport } from "../../components/Failure/failure-model";
import { safeWords } from "../../components/Failure/failure-model";
import { useLiveStore } from "../../store/react";
import { fetchRepos } from "../integrations/actions";
import { openLink } from "../../shell/open-link";
import { send } from "../loomwright/cockpit-api";
import { NOT_READ, type Read, nextRead, replyFailed } from "../schedules/model";
import { safe } from "./model";
import "./project-copies.css";

/** How often the list is read while a copy runs, or while the kernel doesn't answer. */
const AGAIN_MS = 1_000;
export const CHOOSE_ON_GITHUB = "https://github.com/settings/installations";

export interface ProjectCopies {
  readonly read: Read<ProjectCopiesResponse>;
  readonly readAgain: () => void;
}

export function useProjectCopies(api: StudioBridge): ProjectCopies {
  const [read, setRead] = useState<Read<ProjectCopiesResponse>>(NOT_READ);
  const round = useRef(0);
  const readAgain = useCallback(() => {
    const mine = (round.current += 1);
    void send<ProjectCopiesResponse>(api, { method: "GET", path: "/workspaces/copies" }).then((reply) => round.current === mine && setRead((before) => nextRead(before, reply)));
  }, [api]);

  // The kernel's newest event may be GitHub's.
  const { eventLog } = useLiveStore(api);
  const newest = eventLog[eventLog.length - 1]?.id;
  useEffect(() => {
    readAgain();
    return () => void (round.current += 1);
  }, [readAgain, newest]);

  const wait = read.latest !== undefined && (read.latest.kind !== "ok" || read.latest.body.projects.some((p) => p.state === "copying"));
  useEffect(() => {
    if (!wait) return undefined;
    const timer = setTimeout(readAgain, AGAIN_MS);
    return () => clearTimeout(timer);
    // `read` too: each answer starts the next wait.
  }, [wait, read, readAgain]);
  return { read, readAgain };
}

const WHY: Readonly<Record<ProjectCopyStop, string>> = {
  no_access: "GitHub didn't let Studio read it. Look at the GitHub connection, then try again.",
  offline: "GitHub couldn't be reached. Check the internet, then try again.",
  space: "There isn't enough free space on this PC. Make room, then try again.",
  taken: "Something else is in its place in Studio's Linux, and Studio left it as it is.",
  git: "The copy stopped before it was done. Try again.",
};

/** How far a copy is. Nobody knows how big the whole is before the end, so it isn't said. */
export function copyWords({ percent, mb }: { readonly percent: number; readonly mb: number }): string {
  if (percent === 0 && mb === 0) return "Asking GitHub for it";
  if (percent === 100) return "Putting its files in place";
  return `Copying, ${percent}%${mb === 0 ? "" : ` (${mb} MB so far)`}`;
}

/** A project's name alone, or with its owner when the list has more than one. */
export function shownNames(projects: readonly ProjectCopy[]): (repo: string) => string {
  const oneOwner = new Set(projects.map((p) => p.repo.split("/")[0]?.toLowerCase())).size <= 1;
  return (repo) => safe(oneOwner ? (repo.split("/")[1] ?? repo) : repo);
}

export function ProjectCopyList({ api, copies: { read, readAgain } }: { readonly api: StudioBridge; readonly copies: ProjectCopies }) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<Failure>();
  const projects = read.lastOk?.projects ?? [];
  const nameOf = shownNames(projects);

  const alone = async (key: string, work: () => Promise<Failure | undefined>): Promise<void> => {
    setBusy((now) => new Set(now).add(key));
    setFailure(await work());
    setBusy((now) => new Set([...now].filter((k) => k !== key)));
    readAgain();
  };
  const press = (repo: string, stop: boolean): Promise<void> =>
    alone(repo, async () => {
      const path = stop ? "/workspaces/copies/stop" : "/workspaces/copies";
      const reply = await send<ProjectCopyResponse>(api, { method: "POST", path, body: { repo } });
      if (reply.kind === "ok") return undefined;
      return replyFailed(reply, {
        action: stop ? "Stop copying a project" : "Copy a project",
        request: `POST ${path}`,
        undone: stop ? "the copy goes on" : "nothing was copied",
        check: "The list here is read again to show what happened.",
        refused: (code) => (code === "kill_switch_engaged" ? "Everything is stopped, so nothing was copied. Let Studio go on first." : undefined),
      });
    });
  const lookAgain = (): Promise<void> =>
    alone("", async () => {
      const reply = await fetchRepos(api, true);
      return reply.kind === "ok" ? undefined : replyFailed(reply, { action: "Read the projects on GitHub", request: "GET /connectors/github/repos", undone: "the list is as it was", check: "Look again in a moment." });
    });

  return (
    <div className="copies">
      {projects.length > 0 ? (
        <ul className="copies-list" aria-label="Projects on GitHub">
          {projects.map((p) => {
            const name = nameOf(p.repo);
            const report: FailureReport | undefined = p.state === "failed" ? { action: "Copy a project", happened: "no", result: "Nothing half-copied is left", at: p.at, code: p.why, ...(p.said === undefined ? {} : { said: safeWords(p.said) }) } : undefined;
            return (
              <li key={p.repo} data-state={p.state}>
                <div>
                  <strong>{name}</strong>
                  {p.state === "copying" ? (
                    <>
                      <small>{copyWords(p)}</small>
                      <div className="copies-bar" role="progressbar" aria-label={`Copying ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent}>
                        <i style={{ width: `${p.percent}%` }} />
                      </div>
                    </>
                  ) : null}
                  {p.state === "failed" ? (
                    <FailureLine report={report}>
                      <small className="copies-failed">{WHY[p.why]}</small>
                    </FailureLine>
                  ) : null}
                </div>
                {p.state === "done" ? (
                  <span className="copies-here">In Studio</span>
                ) : (
                  <Button size="row" variant={p.state === "copying" ? "ghost" : "secondary"} disabled={busy.has(p.repo)} aria-label={`${p.state === "copying" ? "Stop copying" : p.state === "failed" ? "Try again to copy" : "Copy"} ${name}`} onClick={() => void press(p.repo, p.state === "copying")}>
                    {p.state === "copying" ? "Stop" : p.state === "failed" ? "Try again" : "Copy"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="copies-none">
          <p>GitHub doesn't let Studio see any project yet.</p>
          <Button size="row" onClick={() => void openLink(api, CHOOSE_ON_GITHUB)}>
            Choose on GitHub
          </Button>
          <Button size="row" variant="ghost" disabled={busy.has("")} onClick={() => void lookAgain()}>
            Look again
          </Button>
        </div>
      )}
      <FailureText failure={failure} className="copies-failed" />
    </div>
  );
}
