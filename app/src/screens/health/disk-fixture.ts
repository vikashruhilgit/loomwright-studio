// A disk page reading for tests and the e2e spec (D133): the owner's shape of 2026-12-17 (a large Docker build cache,
// a dangling image, one unused volume, worktrees left by runs, caches, Downloads). Pure data; no app code imports it.
import type { DiskResponse, DiskSection } from "../../api/contract";

export const DISK_AT = "2026-12-17T10:00:00.000Z";

const docker: DiskSection = {
  id: "docker",
  title: "Docker",
  state: "ok",
  at: DISK_AT,
  took_ms: 2140,
  note: null,
  total_mb: 30_413,
  rows: [
    { id: "build-cache", what: "Build cache", path: null, size_mb: 22_016, kind: "docker_build_cache", why: "Regenerable: Docker rebuilds it, so the next builds are slower. 22016 MB of it is not in use.", facts: [], action: "docker.builder-prune", link: null },
    { id: "images-unused", what: "Unused images (3)", path: null, size_mb: 4_210, kind: "docker_image", why: "Tagged images no container uses: removing them costs a re-pull or rebuild.", facts: ["node:22", "python:3.12-slim", "redis:7"], action: "docker.image-prune-unused", link: null },
    { id: "images-dangling", what: "Dangling images (2)", path: null, size_mb: 1_430, kind: "docker_image", why: "Untagged layers no name points at: safe to remove.", facts: ["<none> 1f2e3d4c5b6a", "<none> 9a8b7c6d5e4f"], action: "docker.image-prune-dangling", link: null },
    { id: "volumes-unused", what: "Unused volumes (1)", path: null, size_mb: 2_048, kind: "docker_volume", why: "No container mounts them, but a volume may hold data (a database's files): check each before you prune.", facts: ["studio_pgdata_old (2048 MB)"], action: "docker.volume-prune", link: null },
    { id: "images-in-use", what: "Images in use (1)", path: null, size_mb: 709, kind: "docker_image", why: "A container uses each of these: no prune removes them.", facts: ["postgres:16 (1 container)"], action: null, link: null },
  ],
  actions: [
    { id: "docker.builder-prune", section: "docker", title: "Clear the build cache", command: "docker builder prune -a -f", frees_mb: 22_016, removes: [], costs: "Slower next builds: Docker rebuilds the layers it needs.", safety: "safe", undo: "Can't be undone, but nothing is lost: the cache is rebuilt as you build.", offered: true, check: "Nothing unsaved: a cache Docker rebuilds from your Dockerfiles. Nothing live: Docker keeps any cache a running build uses. Docker must answer again right before it runs." },
    { id: "docker.image-prune-dangling", section: "docker", title: "Remove dangling images", command: "docker image prune -f", frees_mb: 1_430, removes: ["<none> 1f2e3d4c5b6a", "<none> 9a8b7c6d5e4f"], costs: "Nothing: no tag points at them.", safety: "safe", undo: "Can't be undone; they had no name to pull them back by.", offered: true, check: "Nothing unsaved: layers no tag or container points at. Nothing live: Docker keeps an image any container uses. Docker must answer again right before it runs." },
    { id: "docker.image-prune-unused", section: "docker", title: "Remove every image no container uses", command: "docker image prune -a -f", frees_mb: 5_640, removes: ["node:22", "python:3.12-slim", "redis:7", "<none> 1f2e3d4c5b6a", "<none> 9a8b7c6d5e4f"], costs: "A re-pull or rebuild the next time you need one. Images a container uses (even a stopped one) stay.", safety: "caution", undo: "Can't be undone: pull or build the image again.", offered: false, check: "Report only (D71): it can remove an image you built here and never pushed, and no check here can prove that is saved. Run it yourself once you have checked." },
    { id: "docker.volume-prune", section: "docker", title: "Remove unused volumes", command: "docker volume prune -f", frees_mb: 2_048, removes: ["studio_pgdata_old"], costs: "The data in them. On Docker 23 and later only anonymous volumes are removed; named ones stay.", safety: "risky", undo: "Can't be undone: the data in a removed volume is gone.", offered: false, check: "Report only (D71): it can remove the data in a volume, and no check here can prove that is saved. Run it yourself once you have checked." },
    { id: "docker.system-prune", section: "docker", title: "Remove everything unused (not volumes)", command: "docker system prune -a -f", frees_mb: 27_656, removes: ["stopped containers", "unused networks", "images no container uses", "the build cache"], costs: "All of the above: re-pulls, rebuilds and stopped containers' contents. Volumes stay.", safety: "caution", undo: "Can't be undone.", offered: false, check: "Report only (D71): it can remove stopped containers' contents and images you built and never pushed, and no check here can prove that is saved. Run it yourself once you have checked." },
  ],
};

const worktrees: DiskSection = {
  id: "worktrees",
  title: "Worktrees and clones",
  state: "ok",
  at: DISK_AT,
  took_ms: 8_420,
  note: null,
  total_mb: 4_200,
  actions: [],
  rows: [
    { id: "/Users/owner/code/studio/.claude/worktrees/run-stall-net", what: "run-stall-net (fix/run-stall-safety-net)", path: "/Users/owner/code/studio/.claude/worktrees/run-stall-net", size_mb: 2_900, kind: "worktree", why: "Clean and pushed, with nothing running in it. Janitor's sweep removes it once its PR is merged (it checks that, D71); else remove it from its own session.", facts: ["A worktree of studio."], action: null, link: { href: "#/loomwright/1/cleanup", label: "Open studio's Cleanup tab" } },
    { id: "/Users/owner/code/studio/.claude/worktrees/disk-detail", what: "disk-detail (feat/disk-detail-page)", path: "/Users/owner/code/studio/.claude/worktrees/disk-detail", size_mb: 1_300, kind: "worktree", why: "Not safe to remove: in use: process 4242 runs in it; 7 uncommitted or untracked files; no upstream: its commits may exist only here.", facts: ["A worktree of studio."], action: null, link: { href: "#/loomwright/1/cleanup", label: "Open studio's Cleanup tab" } },
  ],
};

const leftovers: DiskSection = {
  id: "leftovers",
  title: "Loomwright leftovers",
  state: "ok",
  at: DISK_AT,
  took_ms: 12,
  note: null,
  total_mb: 812,
  actions: [],
  rows: [{ id: "1:lane-ab12cd34", what: "L3 of automate-2026-12-17-202218", path: null, size_mb: 812, kind: "leftover", why: "Janitor can lane-remove it: done and pushed; lane-remove re-checks it", facts: ["studio · Lanes · janitor read it 2 h ago", "state: done"], action: null, link: { href: "#/loomwright/1/cleanup", label: "Open studio's Cleanup tab" } }],
};

const caches: DiskSection = {
  id: "caches",
  title: "Caches",
  state: "ok",
  at: DISK_AT,
  took_ms: 31_900,
  note: null,
  total_mb: 26_100,
  rows: [
    { id: "derived-data", what: "Xcode DerivedData", path: "/Users/owner/Library/Developer/Xcode/DerivedData", size_mb: 14_300, kind: "cache", why: "Regenerable: Xcode's build products and indexes, rebuilt on the next build. Quit Xcode first.", facts: [], action: "cache.derived-data", link: null },
    { id: "npm", what: "npm cache", path: "/Users/owner/.npm/_cacache", size_mb: 6_900, kind: "cache", why: "Regenerable: npm downloads packages again as installs need them.", facts: [], action: "cache.npm", link: null },
    { id: "tmpdir", what: "Temporary files", path: "/var/folders/xy/abc/T", size_mb: 4_900, kind: "system_temp", why: "The OS's and every app's temp folder (/var/folders/…/T/): macOS clears it itself. Report only.", facts: [], action: null, link: null },
  ],
  actions: [
    { id: "cache.npm", section: "caches", title: "Clear the npm cache", command: "npm cache clean --force", frees_mb: 6_900, removes: ["/Users/owner/.npm/_cacache"], costs: "Slower next installs: packages are downloaded again.", safety: "safe", undo: "Can't be undone, but nothing is lost: npm refills it.", offered: true, check: "Nothing unsaved: a cache its tool refills. Nothing live: refused while npm or npx is running, checked when you ask and again right before it runs." },
    { id: "cache.derived-data", section: "caches", title: "Move DerivedData to the Trash", command: "move to Trash: /Users/owner/Library/Developer/Xcode/DerivedData", frees_mb: 14_300, removes: ["/Users/owner/Library/Developer/Xcode/DerivedData"], costs: "The next Xcode build of each project is a full one, and indexing runs again.", safety: "safe", undo: "Reversible until you empty the Trash.", offered: true, check: "Nothing unsaved: it is moved to the Trash, and what it holds is rebuilt. Nothing live: refused while Xcode or xcodebuild is running, checked when you ask and again right before it runs." },
  ],
};

const downloads: DiskSection = {
  id: "downloads",
  title: "Downloads",
  state: "ok",
  at: DISK_AT,
  took_ms: 1_200,
  note: "14 smaller items (310 MB) are not listed.",
  total_mb: 6_454,
  rows: [{ id: "Xcode_16.dmg", what: "Xcode_16.dmg", path: "/Users/owner/Downloads/Xcode_16.dmg", size_mb: 6_144, kind: "user_data", why: "Your file: only you decide. Move to Trash puts it in the Trash, where it stays until you empty it.", facts: ["A file, changed 52 days ago."], action: "downloads.trash:Xcode_16.dmg", link: null }],
  actions: [{ id: "downloads.trash:Xcode_16.dmg", section: "downloads", title: "Move Xcode_16.dmg to the Trash", command: "move to Trash: /Users/owner/Downloads/Xcode_16.dmg", frees_mb: 6_144, removes: ["/Users/owner/Downloads/Xcode_16.dmg"], costs: "Nothing until you empty the Trash: the item is moved, not deleted.", safety: "safe", undo: "Reversible: drag it back out of the Trash. (Finder's Put Back doesn't know where it came from.)", offered: true, check: "Moved to the Trash, not deleted, and only the item you chose: you can drag it back until you empty the Trash." }],
};

export const DISK_READING: DiskResponse = { sections: [docker, leftovers, worktrees, caches, downloads], measuring: [], cleans: [] };

/** The same machine with Docker's daemon down and the du-heavy sections never measured. */
export const DISK_DOCKER_DOWN: DiskResponse = {
  sections: [
    { ...docker, state: "unavailable", rows: [], actions: [], total_mb: 0, took_ms: 310, note: "Docker is installed, but its daemon didn't answer: failed to connect to the docker API at unix:///Users/owner/.docker/run/docker.sock. Start Docker Desktop to see its disk use." },
    leftovers,
    { ...worktrees, state: "unmeasured", at: null, took_ms: null, rows: [], total_mb: 0 },
    { ...caches, state: "unmeasured", at: null, took_ms: null, rows: [], actions: [], total_mb: 0 },
    { ...downloads, state: "unmeasured", at: null, took_ms: null, rows: [], actions: [], total_mb: 0, note: null },
  ],
  measuring: [],
  cleans: [],
};
