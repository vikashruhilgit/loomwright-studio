// The browser task as the window knows it (D230): which one runs, what it did, and the one way to stop it. The page, the sidebar,
// and the bottom bar all read it here, so they can't disagree.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ApiResult, AskResponse, BrowserStep, BrowserTask, BrowserTaskAsked, BrowserTaskResponse, StudioBridge } from "../../api/contract";
import { WORDS } from "../../platform/words";
import { failed } from "../../components/Failure/failure-log";
import { liveStoreFor, useResource, useRosterEventId } from "../../store/react";
import type { ResourceError } from "../../store/store";
import { send } from "../budget/useUsage";
import type { Reply } from "../budget/model";
import { askBodyOf } from "../chat/continuity";
import { write } from "../chat/model";
import { menubarActions } from "../menubar/MenubarHost";
import { fetchAgentEdit } from "../team/actions";

/** No event says that a page was opened, so a running task's steps are read again this often. */
export const STEPS_EVERY_MS = 2_000;

export interface BrowserNow {
  /** Undefined until the kernel has answered once. */
  readonly known: boolean;
  readonly running: BrowserTask | undefined;
  /** The newest task, running or not. */
  readonly newest: BrowserTask | undefined;
  /** Who works in the running or newest one, by name. */
  readonly name: string;
  readonly error: ResourceError | undefined;
}

export function useBrowserNow(api: StudioBridge): BrowserNow {
  const tasks = useResource("browserTasks", api);
  const agents = useResource("agents", api);
  const list = tasks?.data?.tasks;
  const running = list?.find((task) => task.id === tasks?.data?.running);
  const newest = running ?? list?.[0];
  const agent = newest?.agent ?? "wright";
  const name = agents?.data?.agents.find((a) => a.id === agent)?.display_name ?? (agent === "wright" ? "Wright" : agent);
  return { known: list !== undefined, running, newest, name, error: tasks?.error };
}

/** It opens nothing: it reads the text of a page that the owner sent (D299). */
export const readsText = (task: BrowserTask | undefined): boolean => task?.limits.pages === 0;
/** What it reads, as the owner knows it: the page's text, or the parts they picked (D302). */
export const sentText = (task: BrowserTask): string => (/\(parts of a page(?: on \S+)?\)$/.test(task.task) ? "Parts of a page you sent" : /\(a drawing on a page(?: on \S+)?\)$/.test(task.task) ? "Your drawing on a page" : "The text of a page you sent");
/** The same in a sentence. */
export const whatSent = (task: BrowserTask): string => (sentText(task).startsWith("The text") ? "the page you sent" : "what you sent");

/** One task's steps, again and again while it runs, and once more when it ends. The last good answer stays. */
export function useSteps(api: StudioBridge, task: BrowserTask | undefined): { readonly seen: BrowserTaskResponse | undefined; readonly failure: Reply<unknown> | undefined } {
  const [read, setRead] = useState<{ readonly seen?: BrowserTaskResponse; readonly failure?: Reply<unknown> }>({});
  const id = task?.id;
  const running = task?.status === "running";
  useEffect(() => {
    if (id === undefined) return undefined;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      const reply = await send<BrowserTaskResponse>(api, { method: "GET", path: "/browser/tasks/:id", params: { id } });
      if (over) return;
      setRead((was) => (reply.kind === "ok" ? { seen: reply.body } : { ...was, failure: reply }));
      if (running) timer = setTimeout(() => void look(), STEPS_EVERY_MS);
    };
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [api, id, running]);
  return read.seen?.task.id === id ? { seen: read.seen, failure: read.failure } : { seen: undefined, failure: read.failure };
}

/** Whether anybody on the team may use the browser. `may` is undefined until it was read, `unread` when a member's setting couldn't be. `error`: why the team itself couldn't. */
export function useAnyoneMay(api: StudioBridge): { readonly may: boolean | "unread" | undefined; readonly error: ResourceError | undefined } {
  const team = useResource("agents", api);
  const agents = team?.data?.agents;
  const changed = useRosterEventId(api);
  const [may, setMay] = useState<boolean | "unread" | undefined>(undefined);
  const ids = agents?.map((a) => a.id).join("\n");
  useEffect(() => {
    if (ids === undefined) return undefined;
    let over = false;
    void Promise.all(ids.split("\n").map((id) => fetchAgentEdit(api, id))).then((all) => {
      if (over) return;
      const read = all.flatMap((one) => (one.ok ? [one.body.values.browser?.access ?? "off"] : []));
      // One that couldn't be read may be the one who may, so a "nobody" needs every answer.
      setMay(read.some((access) => access !== "off") ? true : read.length === all.length ? false : "unread");
    });
    return () => {
      over = true;
    };
  }, [api, ids, changed]);
  return { may, error: agents === undefined ? team?.error : undefined };
}

// ---- Stop ----------------------------------------------------------------------------------------------------------

let stopping: number | undefined;
const listeners = new Set<() => void>();
const setStopping = (id: number | undefined): void => {
  stopping = id;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Whether Stop was pressed for this task and hasn't been answered, wherever it was pressed. */
export const useStopping = (id: number | undefined): boolean => useSyncExternalStore(subscribe, () => id !== undefined && stopping === id);

/** Stops task `id`, and only that one. What it says comes from the next read, never from this answer. */
export async function stopTask(api: StudioBridge, id: number): Promise<void> {
  if (stopping === id) return;
  setStopping(id);
  let result: ApiResult<{ readonly stopped: boolean }> | undefined;
  try {
    result = await api.request({ method: "POST", path: "/browser/tasks/:id/stop", params: { id } });
  } catch {
    // As no answer.
  }
  if (result?.ok !== true) {
    const { text, report } = failed(result, { action: "Stop the browser task", request: "POST /browser/tasks/:id/stop", undone: "it may still be working", check: "The bottom bar shows whether it still works once the kernel answers." });
    menubarActions.toast({ status: { state: "failed", label: report.happened === "no" ? "not stopped" : "not known" }, title: report.happened === "no" ? "The browser task wasn't stopped." : "The browser task may not have stopped.", body: text, report });
  }
  liveStoreFor(api).refetch("browserTasks");
  if (stopping === id) setStopping(undefined);
}

// ---- Start again ---------------------------------------------------------------------------------------------------

/** The tasks whose message was sent again: `sending` until the kernel answers, then `sent`. Kept while the window is open. */
const again = new Map<number, "sending" | "sent">();
export const useAgain = (id: number): "sending" | "sent" | undefined => useSyncExternalStore(subscribe, () => again.get(id));

const setAgain = (id: number, state: "sending" | "sent" | undefined): void => {
  if (state === undefined) again.delete(id);
  else again.set(id, state);
  for (const listener of [...listeners]) listener();
};

/**
 * Sends the owner's own message once more, as the message box would. It is an ordinary message of the owner's, so whether a
 * task comes of it goes the usual way (D263). Once for each task, unless it failed. Only for a message that was typed.
 */
export async function startAgain(api: StudioBridge, task: BrowserTask, asked: BrowserTaskAsked): Promise<void> {
  if (!asked.typed || again.has(task.id)) return;
  setAgain(task.id, "sending");
  // The kernel takes the project of a message that continues another from there.
  const more = asked.continues !== null ? { continues: asked.continues } : asked.workspace !== null ? { workspace: asked.workspace } : {};
  const sent = await write<AskResponse>(api, "/ask", undefined, askBodyOf({ text: asked.text, agent: task.agent, ...more }), [`thread:${task.agent}`, "messages"]);
  setAgain(task.id, sent.ok ? "sent" : undefined);
  if (sent.ok) return;
  const { report, text } = sent.failure;
  const no = report.happened === "no";
  menubarActions.toast({ status: { state: "failed", label: no ? "not sent" : "not known" }, title: no ? "Your message wasn't sent again." : "Your message may not have been sent again.", body: text, report });
}

// ---- Words ---------------------------------------------------------------------------------------------------------

/** The words for a code the kernel sent; undefined for one this build doesn't know. */
const wordsFor = (words: Readonly<Record<string, string>>, code: string | null): string | undefined => (code !== null && Object.hasOwn(words, code) ? words[code] : undefined);

export const pagesText = (n: number): string => `${n} ${n === 1 ? "page" : "pages"}`;

/** An address without its `https://`, as the row shows it. Text from a page, so plain text only. */
export const shortAddress = (address: string): string => address.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");

/** The page it is on: the last one that opened. */
export function pageNow(steps: readonly BrowserStep[] | undefined): string | undefined {
  const last = steps?.findLast((step) => (step.did === "opened" || step.did === "read") && step.address !== null);
  return last?.address == null ? undefined : shortAddress(last.address);
}

/** Why a page wasn't opened (`REASONS` in `electron/browser/types.ts`, and what the kernel makes of them). */
const REFUSED: Readonly<Record<string, string>> = {
  "site-not-allowed": "the site's rules don't allow it",
  "site-not-listed": "it isn't on the list of sites",
  "private-address": `it is on this ${WORDS.computer} or a private network`,
  "not-found": "the site wasn't found",
  "bad-certificate": "the site couldn't prove who it is",
  "could-not-load": "it didn't load",
  "too-slow": "it took too long",
  "site-password": "it asked for a name and password",
  download: "it was a download",
  "not-a-page": "it is a PDF file",
  stopped: "the browser was stopped",
};

export function stepText({ did, site, address, refused }: BrowserStep): string {
  const where = address === null ? undefined : shortAddress(address);
  if (did === "scrolled") return "Scrolled down";
  if (did === "refused") {
    const why = wordsFor(REFUSED, refused);
    return `${where === undefined ? "A page wasn't opened" : `Didn't open ${where}`}${why === undefined ? "" : `: ${why}`}`;
  }
  return `${did === "opened" ? "Opened" : "Read"} ${where ?? site ?? "a page"}`;
}

const ENDED: Readonly<Record<string, string>> = {
  owner: "You stopped this",
  paused: "Stopped, because everything was paused",
  kill_switch: "Stopped by the kill switch",
  studio_stopped: "Cut off when Studio stopped",
  token_limit: "Out of tokens before it could report",
  took_too_long: "Out of time before it could report",
  no_report: "It ended without a report",
};

/** How a finished task ended, in a few words. */
export const endedText = (task: BrowserTask): string => (task.status === "done" ? "Finished" : (wordsFor(ENDED, task.outcome) ?? "It failed and gave no report"));

/** Says once that work began and once that it ended, for a screen reader. Nothing for what was so when the window opened. */
export function useSaidOnce({ known, running, newest, name }: BrowserNow): string {
  const [said, setSaid] = useState("");
  const was = useRef<number | null | undefined>(undefined);
  const now = known ? (running?.id ?? null) : undefined;
  const text = newest !== undefined && readsText(newest) ? whatSent(newest) : undefined;
  useEffect(() => {
    const before = was.current;
    if (now === undefined) return;
    was.current = now;
    if (before === undefined || before === now) return;
    if (text !== undefined) setSaid(now === null ? `${name} is done with ${text}.` : `${name} is reading ${text}.`);
    else setSaid(now === null ? `${name} stopped using the browser.` : `${name} is using the browser.`);
  }, [now, name, text]);
  return said;
}
