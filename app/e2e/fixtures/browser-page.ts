// What the Browser screen's pictures and its window test show. Every name and address is made up; no site is opened.
import type { AgentEditResponse, BrainMessage, BrowserStep, BrowserTask, BrowserTaskResponse, BrowserTasksResponse, RosterEntry } from "../../src/api/contract";

export type BrowserScene = "off" | "idle" | "working" | "done" | "stopped" | "lost";
export const SCENES: readonly BrowserScene[] = ["off", "idle", "working", "done", "stopped", "lost"];

const minute = (m: number): string => new Date(2026, 11, 28, 9, m).toISOString();
const step = (m: number, did: BrowserStep["did"], address: string | null, refused: string | null = null): BrowserStep => ({ at: minute(m), did, site: address === null ? null : new URL(address).hostname, address, refused });
const STEPS: readonly BrowserStep[] = [
  step(2, "opened", "https://tidewater.example/"),
  step(2, "opened", "https://tidewater.example/news"),
  step(3, "refused", "https://walled.example/ferries", "site-not-allowed"),
  step(3, "opened", "https://tidewater.example/news/winter-sailings"),
  step(4, "scrolled", null),
];

const BASE: BrowserTask = {
  id: 7, agent: "wright", task: "Find out when the winter boats to Little Skerry run, and which days have none.", model: "claude-sonnet-5-6", model_by: "setting", sites: null,
  limits: { pages: 20, tokens: 200_000, pause_seconds: 5, minutes: 10 }, status: "running", outcome: null, pages: 4, tokens: 41_200, started_at: minute(2), ended_at: null, asked_message: 41,
};
const ENDS: Partial<Record<BrowserScene, Partial<BrowserTask>>> = {
  working: {},
  done: { status: "done", outcome: "reported", ended_at: minute(5) },
  stopped: { status: "stopped", outcome: "owner", ended_at: minute(4) },
  lost: { status: "lost", outcome: "studio_stopped", ended_at: minute(4) },
};
const taskOf = (scene: BrowserScene): BrowserTask | undefined => (ENDS[scene] === undefined ? undefined : { ...BASE, ...ENDS[scene] });

const agent = (id: string, display_name: string, hue: string): RosterEntry =>
  ({ id, display_name, role: id === "wright" ? "lead" : "Reads the news for you", status: "on", avatar: { shape: id === "wright" ? "whale" : "jellyfish", hue } }) as unknown as RosterEntry;

/** The bodies of the reads this screen makes, for one scene. */
export function browserScene(scene: BrowserScene): { readonly tasks: BrowserTasksResponse; readonly task: BrowserTaskResponse | undefined; readonly agents: { readonly agents: readonly RosterEntry[] }; readonly messages: { readonly messages: readonly BrainMessage[] }; edit(id: string): AgentEditResponse } {
  const task = taskOf(scene);
  return {
    tasks: { running: task?.status === "running" ? task.id : null, tasks: task === undefined ? [] : [task] },
    task: task === undefined ? undefined : { task: { ...task, report: null }, steps: STEPS },
    agents: { agents: [agent("wright", "Wright", "accent"), agent("scout", "Scout", "teal")] },
    messages: { messages: [{ id: 41, queue_id: 41, agent: "wright", source: "ask", text: "When do the winter boats to Little Skerry run?", status: "replied", session_id: 51, reply_text: "I'll look that up.", detail: null, created_at: minute(1), updated_at: minute(1), from_agent: null, depth: 0, reply_to: null, workspace: null } as BrainMessage] },
    edit: (id) => ({ id, version: "1", values: { model: "claude-sonnet-5-6", effort: null, limits: { tokens_per_day: null, sessions_at_once: null, delegation_depth: null }, browser: id === "wright" && scene !== "off" ? { access: "public" } : null }, role: null, manages: [] }),
  };
}
