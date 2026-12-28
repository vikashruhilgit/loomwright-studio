// Stands for the main process and the kernel, for the real window of Studio: made-up data, and the real place of the page.
import { ipcRenderer } from "electron";
import { browserScene } from "../app/e2e/fixtures/browser-page";
import { INVALID_LINK_ROUTE } from "../app/src/screens/menubar/state";
import { fakeBridge, ok } from "../app/src/store/fake-bridge";

const f = fakeBridge();
const b = browserScene("working");
const status = { kernel: { version: "1", uptime_s: 1, pid: 7 }, kill_switch: { engaged: false, since: null }, auth: [], sessions: [{ id: 1, agent: "wright", model: null, pgid: 9, started_at: null, status: "running", cwd: null }], kill_unconfirmed: [], orphaned: [], queue: { pending: 0, events: [] }, wakeups: { pending: 0, items: [] }, tokens_today: { day: "2026-12-29", agents: [] }, cap_state: [] };
f.route("GET /status", () => ok(status));
f.route("GET /agents", () => ok(b.agents));
f.route("GET /browser/tasks", () => ok(b.tasks));
f.route("GET /browser/tasks/:id", () => ok(b.task));
f.route("GET /agents/:id/edit", (r) => ok(b.edit(String((r as { params?: { id?: string } }).params?.id))));
f.route("GET /approvals", () => ok({ approvals: [] }));
f.route("GET /sessions", () => ok({ sessions: [] }));

const onTop = process.argv.includes("--studio-on-top");
let ask = (): void => undefined;
let navigate: (route: never) => void = () => undefined;
f.bridge.onNavigate = ((listener: typeof navigate) => ((navigate = listener), () => undefined)) as never;
f.bridge.quit = { onAsked: (listener) => ((ask = listener), () => undefined), answer: async () => undefined };
f.bridge.browser = {
  can: async () => true,
  onShown: () => () => undefined,
  // Today the page goes away while something covers it. With Studio on top it stays for as long as its box is there.
  place: (place) => (place === null && onTop && document.querySelector(".browser-live") !== null ? Promise.resolve(true) : (ipcRenderer.invoke("trial:place", place) as Promise<boolean>)),
};
Object.assign(window, { api: f.bridge, trial: { dialog: () => ask(), message: () => navigate(INVALID_LINK_ROUTE as never) } });
setInterval(() => f.emit({ type: "heartbeat", latest_id: 0 } as never), 300);
