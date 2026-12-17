// The disk page's Docker section (D133): only when the `docker` CLI is installed and its daemon answers (invariant 5).
// Two read-only calls, each with a time limit: `docker system df --format json` (one line per type: its total, how
// much Docker counts reclaimable) and `docker system df -v --format json` (each image, container, volume and build
// cache record). From them, six named cleanups, each with its exact command, what it frees, what it costs and how safe
// it is. Nothing here runs a prune: the kernel runs one only after the owner's card (`./clean.ts`).
//
// Docker prints sizes as human strings in decimal units ("1.2GB", "512MB", "0B"); the parser also takes numbers, so a
// CLI that prints bytes reads the same.
import type { ExecFn } from "../sample.js";
import type { DiskAction, DiskRow, DiskSection } from "./types.js";
import { SECTION_TITLES, bySize, totalOf } from "./types.js";

/** Each Docker read's time limit: `df -v` walks every layer and is slow on a big cache. */
export const DOCKER_READ_TIMEOUT_MS = 30_000;

const UNITS: Readonly<Record<string, number>> = Object.freeze({ b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 });

/** Docker's size (`"1.234GB"`, `"0B"`, a number of bytes) in MB (2^20 bytes, as every other row), or null. */
export function dockerSizeMb(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v / 1024 ** 2;
  if (typeof v !== "string") return null;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([kKmMgGtT]?i?[bB])\s*/.exec(v);
  if (m === null) return null;
  const unit = UNITS[(m[2] ?? "b").toLowerCase()];
  return unit === undefined ? null : (Number(m[1]) * unit) / 1024 ** 2;
}

const round = (mb: number): number => Math.round(mb);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number.parseInt(str(v), 10);
  return Number.isFinite(n) ? n : 0;
};
const yes = (v: unknown): boolean => v === true || str(v).toLowerCase() === "true";

export interface DockerSummaryLine {
  readonly type: string;
  readonly size_mb: number | null;
  readonly reclaimable_mb: number | null;
  readonly total: number;
  readonly active: number;
}

/** `docker system df --format json`: one JSON object per line (`{Type, TotalCount, Active, Size, Reclaimable}`). */
export function parseDockerSummary(stdout: string): DockerSummaryLine[] {
  const out: DockerSummaryLine[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      out.push({ type: str(o.Type), size_mb: dockerSizeMb(o.Size), reclaimable_mb: dockerSizeMb(o.Reclaimable), total: num(o.TotalCount), active: num(o.Active) });
    } catch {
      // A line that isn't JSON says nothing.
    }
  }
  return out;
}

export interface DockerImage {
  readonly id: string;
  readonly name: string;
  readonly dangling: boolean;
  readonly containers: number;
  readonly size_mb: number | null;
}
export interface DockerContainer {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly state: string;
  readonly size_mb: number | null;
}
export interface DockerVolume {
  readonly name: string;
  readonly links: number;
  readonly size_mb: number | null;
}
export interface DockerBuildRecord {
  readonly in_use: boolean;
  readonly size_mb: number | null;
}
export interface DockerVerbose {
  readonly images: readonly DockerImage[];
  readonly containers: readonly DockerContainer[];
  readonly volumes: readonly DockerVolume[];
  readonly build: readonly DockerBuildRecord[];
}

const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);

/** `docker system df -v --format json`: one object `{Images, Containers, Volumes, BuildCache}`; null when unreadable. */
export function parseDockerVerbose(stdout: string): DockerVerbose | null {
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(stdout.trim()) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  return {
    images: arr(o.Images).map((i) => {
      const repo = str(i.Repository);
      const tag = str(i.Tag);
      const dangling = (repo === "" || repo === "<none>") && (tag === "" || tag === "<none>");
      // UniqueSize is what removing the image frees; Size counts layers it shares with others.
      const unique = dockerSizeMb(i.UniqueSize);
      return { id: str(i.ID), name: dangling ? `<none> ${str(i.ID).replace(/^sha256:/, "").slice(0, 12)}` : `${repo}:${tag}`, dangling, containers: num(i.Containers), size_mb: unique ?? dockerSizeMb(i.Size) };
    }),
    containers: arr(o.Containers).map((c) => ({ id: str(c.ID), name: str(c.Names), image: str(c.Image), state: str(c.State), size_mb: dockerSizeMb(c.Size) })),
    volumes: arr(o.Volumes).map((v) => ({ name: str(v.Name), links: num(v.Links), size_mb: dockerSizeMb(v.Size) })),
    build: arr(o.BuildCache).map((b) => ({ in_use: yes(b.InUse), size_mb: dockerSizeMb(b.Size) })),
  };
}

const sum = (xs: readonly { readonly size_mb: number | null }[]): number => xs.reduce((s, x) => s + (x.size_mb ?? 0), 0);

/** The six Docker cleanups, by id. The command is fixed here; nothing from the scan is ever put in it. */
export const DOCKER_COMMANDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "docker.builder-prune": ["builder", "prune", "-a", "-f"],
  "docker.image-prune-dangling": ["image", "prune", "-f"],
  "docker.image-prune-unused": ["image", "prune", "-a", "-f"],
  "docker.container-prune": ["container", "prune", "-f"],
  "docker.volume-prune": ["volume", "prune", "-f"],
  "docker.system-prune": ["system", "prune", "-a", "-f"],
});

/** The section from the two reads. Pure, for tests. */
export function dockerSection(summary: readonly DockerSummaryLine[], verbose: DockerVerbose | null, at: string, tookMs: number): DiskSection {
  const line = (type: string): DockerSummaryLine | undefined => summary.find((s) => s.type.toLowerCase().startsWith(type));
  const images = verbose?.images ?? [];
  const dangling = images.filter((i) => i.dangling);
  const unused = images.filter((i) => i.containers === 0);
  const inUse = images.filter((i) => i.containers > 0);
  const stopped = (verbose?.containers ?? []).filter((c) => c.state !== "running" && c.state !== "paused" && c.state !== "restarting");
  const unusedVolumes = (verbose?.volumes ?? []).filter((v) => v.links === 0);
  const usedVolumes = (verbose?.volumes ?? []).filter((v) => v.links > 0);
  const buildReclaim = line("build")?.reclaimable_mb ?? (verbose === null ? null : sum(verbose.build.filter((b) => !b.in_use)));
  const rows: DiskRow[] = [];
  const row = (r: Omit<DiskRow, "path" | "link">): void => void rows.push({ ...r, path: null, link: null });
  const build = line("build");
  if (build !== undefined || (verbose?.build.length ?? 0) > 0) {
    row({ id: "build-cache", what: "Build cache", size_mb: build?.size_mb ?? sum(verbose?.build ?? []), kind: "docker_build_cache", why: `Regenerable: Docker rebuilds it, so the next builds are slower. ${buildReclaim === null ? "" : `${round(buildReclaim)} MB of it is not in use.`}`.trim(), facts: [], action: "docker.builder-prune" });
  }
  if (dangling.length > 0) row({ id: "images-dangling", what: `Dangling images (${dangling.length})`, size_mb: sum(dangling), kind: "docker_image", why: "Untagged layers no name points at: safe to remove.", facts: dangling.slice(0, 20).map((i) => i.name), action: "docker.image-prune-dangling" });
  const unusedTagged = unused.filter((i) => !i.dangling);
  if (unusedTagged.length > 0) row({ id: "images-unused", what: `Unused images (${unusedTagged.length})`, size_mb: sum(unusedTagged), kind: "docker_image", why: "Tagged images no container uses: removing them costs a re-pull or rebuild.", facts: unusedTagged.slice(0, 20).map((i) => i.name), action: "docker.image-prune-unused" });
  if (inUse.length > 0) row({ id: "images-in-use", what: `Images in use (${inUse.length})`, size_mb: sum(inUse), kind: "docker_image", why: "A container uses each of these: no prune removes them.", facts: inUse.slice(0, 20).map((i) => `${i.name} (${i.containers} container${i.containers === 1 ? "" : "s"})`), action: null });
  if (stopped.length > 0) row({ id: "containers-stopped", what: `Stopped containers (${stopped.length})`, size_mb: sum(stopped), kind: "docker_container", why: "Stopped: removing one loses what it wrote inside itself (not its volumes).", facts: stopped.slice(0, 20).map((c) => `${c.name} (${c.image}, ${c.state})`), action: "docker.container-prune" });
  if (unusedVolumes.length > 0) row({ id: "volumes-unused", what: `Unused volumes (${unusedVolumes.length})`, size_mb: sum(unusedVolumes), kind: "docker_volume", why: "No container mounts them, but a volume may hold data (a database's files): check each before you prune.", facts: unusedVolumes.map((v) => `${v.name}${v.size_mb === null ? "" : ` (${round(v.size_mb)} MB)`}`), action: "docker.volume-prune" });
  if (usedVolumes.length > 0) row({ id: "volumes-in-use", what: `Volumes in use (${usedVolumes.length})`, size_mb: sum(usedVolumes), kind: "docker_volume", why: "A container mounts each of these: no prune removes them.", facts: usedVolumes.slice(0, 20).map((v) => v.name), action: null });
  const rounded = rows.map((r) => ({ ...r, size_mb: r.size_mb === null ? null : round(r.size_mb) }));
  const reclaimAll = (["images", "containers", "build"] as const).reduce<number | null>((s, t) => {
    const r = line(t)?.reclaimable_mb;
    return r === undefined || r === null ? s : (s ?? 0) + r;
  }, null);
  const mb = (n: number | null): number | null => (n === null ? null : round(n));
  const actions: DiskAction[] = [];
  const act = (id: keyof typeof DOCKER_COMMANDS & string, a: Omit<DiskAction, "id" | "section" | "command">): void =>
    void actions.push({ id, section: "docker", command: `docker ${(DOCKER_COMMANDS[id] ?? []).join(" ")}`, ...a });
  if (rounded.some((r) => r.action === "docker.builder-prune")) act("docker.builder-prune", { title: "Clear the build cache", frees_mb: mb(buildReclaim), removes: [], costs: "Slower next builds: Docker rebuilds the layers it needs.", safety: "safe", undo: "Can't be undone, but nothing is lost: the cache is rebuilt as you build.", offered: true, check: "Nothing unsaved: a cache Docker rebuilds from your Dockerfiles. Nothing live: Docker keeps any cache a running build uses. Docker must answer again right before it runs." });
  if (dangling.length > 0) act("docker.image-prune-dangling", { title: "Remove dangling images", frees_mb: mb(sum(dangling)), removes: dangling.map((i) => i.name), costs: "Nothing: no tag points at them.", safety: "safe", undo: "Can't be undone; they had no name to pull them back by.", offered: true, check: "Nothing unsaved: layers no tag or container points at. Nothing live: Docker keeps an image any container uses. Docker must answer again right before it runs." });
  if (unusedTagged.length > 0 || dangling.length > 0) act("docker.image-prune-unused", { title: "Remove every image no container uses", frees_mb: mb(sum(unused)), removes: unused.map((i) => i.name), costs: "A re-pull or rebuild the next time you need one. Images a container uses (even a stopped one) stay.", safety: "caution", undo: "Can't be undone: pull or build the image again.", offered: false, check: "Report only (D71): it can remove an image you built here and never pushed, and no check here can prove that is saved. Run it yourself once you have checked." });
  if (stopped.length > 0) act("docker.container-prune", { title: "Remove stopped containers", frees_mb: mb(sum(stopped)), removes: stopped.map((c) => `${c.name} (${c.image})`), costs: "Anything a stopped container wrote inside itself. Its volumes stay.", safety: "caution", undo: "Can't be undone: the containers are gone; their images stay.", offered: false, check: "Report only (D71): it can remove what a stopped container wrote inside itself, and no check here can prove that is saved. Run it yourself once you have checked." });
  if (unusedVolumes.length > 0) act("docker.volume-prune", { title: "Remove unused volumes", frees_mb: mb(sum(unusedVolumes)), removes: unusedVolumes.map((v) => v.name), costs: "The data in them. On Docker 23 and later only anonymous volumes are removed; named ones stay.", safety: "risky", undo: "Can't be undone: the data in a removed volume is gone.", offered: false, check: "Report only (D71): it can remove the data in a volume, and no check here can prove that is saved. Run it yourself once you have checked." });
  if (rounded.some((r) => r.action !== null)) act("docker.system-prune", { title: "Remove everything unused (not volumes)", frees_mb: mb(reclaimAll), removes: ["stopped containers", "unused networks", "images no container uses", "the build cache"], costs: "All of the above: re-pulls, rebuilds and stopped containers' contents. Volumes stay.", safety: "caution", undo: "Can't be undone.", offered: false, check: "Report only (D71): it can remove stopped containers' contents and images you built and never pushed, and no check here can prove that is saved. Run it yourself once you have checked." });
  return { id: "docker", title: SECTION_TITLES.docker, state: "ok", at, took_ms: tookMs, note: verbose === null ? "Docker's per-item listing (df -v) could not be read; the totals are from its summary." : null, rows: bySize(rounded), actions, total_mb: round(totalOf(rounded)) };
}

/** The first line of a failed Docker call, for the page. */
function firstLine(text: string): string {
  return (text.split("\n").find((l) => l.trim() !== "") ?? "").trim().slice(0, 300);
}

export interface DockerScanDeps {
  readonly exec: ExecFn;
  /** The `docker` CLI's path, or null when not installed. */
  readonly docker: string | null;
  readonly now: () => Date;
}

/** The Docker section: absent without the CLI, unavailable when the daemon doesn't answer. Never throws. */
export async function scanDocker(deps: DockerScanDeps): Promise<DiskSection> {
  const started = deps.now().getTime();
  const base = { id: "docker" as const, title: SECTION_TITLES.docker, rows: [], actions: [], total_mb: 0 };
  if (deps.docker === null) return { ...base, state: "absent", at: deps.now().toISOString(), took_ms: 0, note: "Docker isn't installed on this machine (no docker command found)." };
  const summary = await deps.exec(deps.docker, ["system", "df", "--format", "json"], { timeoutMs: DOCKER_READ_TIMEOUT_MS });
  const lines = summary.ok ? parseDockerSummary(summary.stdout) : [];
  if (!summary.ok || lines.length === 0) {
    const why = firstLine(summary.message) || "it printed nothing Studio could read";
    return { ...base, state: "unavailable", at: deps.now().toISOString(), took_ms: deps.now().getTime() - started, note: `Docker is installed, but its daemon didn't answer: ${why}. Start Docker Desktop to see its disk use.` };
  }
  const verbose = await deps.exec(deps.docker, ["system", "df", "-v", "--format", "json"], { timeoutMs: DOCKER_READ_TIMEOUT_MS });
  const at = deps.now();
  return dockerSection(lines, verbose.ok ? parseDockerVerbose(verbose.stdout) : null, at.toISOString(), at.getTime() - started);
}
