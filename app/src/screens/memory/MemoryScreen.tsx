// The Memory screen (phase 7 item 06): each agent's memory files and the shared ones as a
// tree, a file's view, an editor that saves, and the conflict view that shows the text on disk
// beside the owner's edit, built to the approved GUI v2 mockup (`memoryScreen`).
//
// - Data: `GET /memory` (the tree), `GET /memory/file?path=` (the open file and its content
//   hash) and `GET /settings` (only its `data_dir`, for the root shown above the tree). All
//   three are screen-local reads; no resource is added to the live store. The tree is keyed by
//   path and every read keeps the last answer until a newer one lands, so rows keep their place.
//   The screen also reads the live store's existing `agents` resource, for the avatars on the folders
//   only: a roster that has not answered or failed changes nothing else (the avatars fall back).
//   Archived crew (hk-1) are left out of the tree until Show archived: that reads `GET /memory?archived=1`.
//   Their files stay on disk. Turning the toggle off while one of their files is open returns to the overview.
// - Writes: Save is one `PUT /memory/file` with the hash the file was opened at as `base_hash`.
//   The kernel checks it against the file on disk. A `409` is a conflict (both versions are
//   shown, nothing was written); any other refusal, and a save nobody answered, keep the draft
//   and say it was not saved, naming the code. Nothing shown changes before the kernel answers.
// - The draft is kept by file for the window's lifetime (D191), so no refetch, feed event, outage or trip to another
//   screen replaces it. A
//   file view that is not being edited reads its file again when the feed says memory changed;
//   an editor never does.
// - Delete (D52): only an agent's skill file (`<agent>/skills/<file>.md`) has Delete. It asks first (a confirm
//   dialog naming the file), then sends one `DELETE /memory/file` with the hash the file was opened at as
//   `base_hash`. The row leaves the tree only after a `200`, whose toast names the backup the kernel kept beside
//   it; a `409` shows the text on disk now and deletes nothing; a timeout or an unrecognised `2xx` says the outcome
//   is not confirmed and reads the tree and the file again; any other refusal says nothing was deleted.
// - Live: a `memory_updated` or `session_status` event reads the tree again. The kernel records
//   `memory_updated` for the owner's own writes and for a memory proposal the kernel applied on
//   the owner's Allow once (wa-f, `by: "kernel"`); an agent's own write shows when a session
//   ends (`session_status`) or on the next read, and a save over it is refused by the hash.
// - The kernel going away: the screen keeps its last data (the title-bar count line reads "last known"), Edit,
//   Save and the conflict's actions are off, the draft stays, and it never falls back to the empty state. The
//   last tree and `data_dir` live in `held.ts`, so a screen mounted while the kernel is away draws them too. One
//   band is on screen: the shell's, or this screen's own when only its read noticed. A request nobody answered
//   shows no request text.
// - The count line goes to the title bar through `held.ts` (`index.tsx`'s `Subtitle`); paths under the home
//   folder read `~/…`.
// - A file whose tree entry carries the kernel's `old_manual` mark (wa-b: Wright's edited `role.md` that still holds
//   the old manual) shows one plain note above its view; its text and the check are `model.ts`'s.
// - The keys: J / K and the arrows move between files, Enter opens one, Esc leaves a file view
//   (focus on that file's button) or an unchanged editor. ⌘K: `memory.open:<path>` and `memory.edit`.
//
// `index.tsx` hands this screen the bridge, so no store hook runs without one.
import { ReadFailure, type Unread, isDown, unreadOf } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ApiResult,
  MemoryConflictError,
  MemoryDeleteBody,
  MemoryDeleteResponse, MemoryRestoreBody, MemoryRestoreResponse,
  MemoryFileResponse,
  MemoryTreeResponse,
  MemoryWriteBody,
  MemoryWriteResponse,
  SettingsResponse,
  StudioBridge,
} from "../../api/contract";
import { isComposingKey, isEditableTarget } from "../../commands/keyboard";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Dialog } from "../../components/Dialog/Dialog";
import { ToastStack } from "../../components/Toast/Toast";
import type { ToastItem } from "../../components/Toast/Toast";
import { useLiveStore, useResource } from "../../store/react";
import { useKernelReach, withLastKnown } from "../../shell/last-known";
import { useHomeDir } from "../../shell/useHomeDir";
import { printable } from "../approvals/printable";
import { useMemoryCommands } from "./commands";
import { heldDataDir, heldTree, holdDataDir, holdTree, setMemorySubtitle } from "./held";
import {
  DELETE_CONFLICT_TEXT,
  MEMORY_TEST_IDS as IDS,
  OLD_MANUAL_TEXT,
  contentToSend,
  countText,
  draftOnTop,
  entryOf,
  fileCount,
  folderOf,
  fileOrder,
  hasOldManual,
  isConflictBody,
  isDeleteBody,
  isDirty,
  isFileBody,
  isSkillPath,
  isTreeBody,
  memoryRefetchMark,
  modifiedText,
  DELETE_STEP,
  RESTORE_STEP,
  isNewerFile,
  isRestoreBody,
  restoredPath,
  SAVE_STEP,
  openDraft,
  versionOf,
} from "./model";
import type { MemoryDraft } from "./model";
import { ConflictView, FileView, MemoryEditor, MemoryEmpty, MemoryFailure, MemoryFrame, MemoryLoading, MemoryOverview, MemoryTree, READ_MEMORY } from "./MemoryViews";
import type { MemoryState } from "./MemoryViews";
import { navigation, useDraft, useKept, usePlaceName } from "../../shell/navigation";
import type { Failure, Told } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";

const NO_EDITS: ReadonlyMap<string, MemoryDraft> = new Map();

// ---- reading and writing ------------------------------------------------------------------------------------

const NO_ANSWER = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } } as const;

/** One call: a throw is "no answer", and a success whose body is not the shape `valid` accepts is a failed read, never data. */
async function call<R>(api: StudioBridge, request: Parameters<StudioBridge["request"]>[0], valid: (body: unknown) => boolean): Promise<ApiResult<R>> {
  let result: ApiResult<R>;
  try {
    result = await api.request<R>(request);
  } catch {
    return NO_ANSWER;
  }
  if (result.ok && !valid(result.body)) return { ok: false, status: result.status, body: { error: "invalid_response" } };
  return result;
}

/** `archived` asks for the folders Show archived reveals. Off, the query is absent and the kernel leaves them out. */
const readTree = (api: StudioBridge, archived: boolean) =>
  call<MemoryTreeResponse>(api, archived ? { method: "GET", path: "/memory", query: { archived: "1" } } : { method: "GET", path: "/memory" }, isTreeBody);

/** A file in `shared/`, or in a folder this tree still lists. An archived member's folder is absent once the toggle is off. */
function stillListed(tree: MemoryTreeResponse, path: string): boolean {
  const folder = folderOf(path);
  return folder === "shared" || folder === "" || tree.agents.some((agent) => agent.agent === folder);
}
const readFile = (api: StudioBridge, path: string) => call<MemoryFileResponse>(api, { method: "GET", path: "/memory/file", query: { path } }, isFileBody);
const readSettings = (api: StudioBridge) => call<SettingsResponse>(api, { method: "GET", path: "/settings" }, (b) => typeof (b as Partial<SettingsResponse> | null)?.data_dir === "string");
const writeFile = (api: StudioBridge, body: MemoryWriteBody) => call<MemoryWriteResponse>(api, { method: "PUT", path: "/memory/file", body }, (b) => typeof b === "object" && b !== null);
const restoreFile = (api: StudioBridge, body: MemoryRestoreBody) => call<MemoryRestoreResponse>(api, { method: "POST", path: "/memory/file/restore", body }, isRestoreBody);
const deleteFile = (api: StudioBridge, body: MemoryDeleteBody) => call<MemoryDeleteResponse>(api, { method: "DELETE", path: "/memory/file", body }, isDeleteBody);

// ---- the screen -----------------------------------------------------------------------------------------------------

export interface MemoryScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

export function MemoryScreen({ api, registry = commandRegistry }: MemoryScreenProps) {
  const { connection, eventLog } = useLiveStore(api);
  const reach = useKernelReach(api);
  const home = useHomeDir(api);
  // The roster is read for the avatars on the folders only; until it answers (or if it fails) they fall back.
  const roster = useResource("agents", api)?.data?.agents;
  // Seeded from what answered earlier in this session (`held.ts`), so a screen mounted while the kernel does not
  // answer draws the last-known tree, not the skeleton or an error card.
  const [tree, setTree] = useState<MemoryTreeResponse | undefined>(heldTree);
  const [treeError, setTreeError] = useState<Unread | undefined>();
  const [dataDir, setDataDir] = useState<string | undefined>(heldDataDir);
  const [now, setNow] = useState(() => Date.now());
  const [openPath, setOpenPath] = useKept<string | null>("memory:open", null);
  const [file, setFile] = useState<MemoryFileResponse | undefined>();
  const [fileError, setFileError] = useState<Unread | undefined>();
  // D191: unsaved edits, by file, kept for the window's lifetime: leaving the screen or the file never loses one.
  const [edits, setEdits] = useDraft<ReadonlyMap<string, MemoryDraft>>("memory-edits", NO_EDITS);
  /** The file whose unsaved edit is set aside while the owner reads the file itself (the editor's breadcrumb). */
  const [aside, setAside] = useKept<string | null>("memory:aside", null);
  const heldEdit = openPath === null ? undefined : edits.get(openPath);
  const draft = aside !== null && aside === openPath ? undefined : heldEdit;
  const openPath$ = useRef(openPath);
  const setDraft = useCallback(
    (next: MemoryDraft | undefined | ((now: MemoryDraft | undefined) => MemoryDraft | undefined), path: string | null = openPath$.current): void => {
      if (path === null) return;
      setEdits((all) => {
        const to = typeof next === "function" ? next(all.get(path)) : next;
        const map = new Map(all);
        if (to === undefined) map.delete(path);
        else map.set(path, to);
        return map.size === 0 ? NO_EDITS : map;
      });
    },
    [setEdits],
  );
  /** The first tree read after a return: a file that went away meanwhile is said, not silently closed. */
  const returned = useRef(navigation.arrival === "return");
  const [conflict, setConflict] = useState<MemoryConflictError | undefined>();
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Failure | undefined>();
  /** The file a Delete asked about (its path and the hash it was opened at), while the confirm is open. */
  const [restoring, setRestoring] = useState(false);
  const [restoreAsk, setRestoreAsk] = useState<{ readonly copy: string; readonly hash: string } | null>(null);
  const [deleteAsk, setDeleteAsk] = useState<{ readonly path: string; readonly hash: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<Told | undefined>();
  /** hk-1: off until the owner asks to see archived crew. The tree is read again with the new query. */
  const [showArchived, setShowArchived] = useKept("memory:archived", false);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [announcement, setAnnouncement] = useState("");
  const [activePath, setActivePath] = useKept<string | null>("memory:active", null);
  const mounted = useRef(true);
  const treeSeq = useRef(0);
  const fileSeq = useRef(0);
  const toastSeq = useRef(0);
  const saveInFlight = useRef(false);
  const deleteInFlight = useRef(false);
  const draft$ = useRef(draft);
  const rootRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** The selector focus goes to once the next view is drawn. */
  const focusAfter = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ---- reads --------------------------------------------------------------------------------------------------

  const refetchTree = useCallback(async (): Promise<void> => {
    treeSeq.current += 1;
    const mine = treeSeq.current;
    const result = await readTree(api, showArchived);
    if (!mounted.current || mine !== treeSeq.current) return;
    // A read the kernel did not answer (or refused) never replaces what is on screen.
    setTree((last) => (result.status === 0 ? last : result.ok ? result.body : last));
    if (result.ok) {
      // The held tree is what a later mount draws before the kernel answers. Keep the default (archived hidden),
      // so coming back never flashes the folders Show archived had revealed.
      if (!showArchived) holdTree(result.body);
      // The open file's folder left this tree (Show archived turned off). A draft stays.
      const open = openPath$.current;
      if (open !== null && draft$.current === undefined && !stillListed(result.body, open)) {
        fileSeq.current += 1;
        setOpenPath(null);
        setFile(undefined);
        setFileError(undefined);
        setDeleteError(undefined);
        focusAfter.current = `[data-testid="${IDS.showArchived}"]`;
        if (returned.current) navigation.fallBack("#/memory", `memory/${open} is no longer there, so this is the memory tree.`);
      }
      returned.current = false;
    }
    setTreeError(result.ok ? undefined : unreadOf(result));
    setNow(Date.now());
  }, [api, showArchived, setOpenPath]);

  // Any event that says memory may have changed (and a change of connection) reads the tree again.
  const feedMark = `${memoryRefetchMark(eventLog)}:${connection.state}`;
  useEffect(() => { void refetchTree(); }, [refetchTree, feedMark]);

  // The root shown above the tree is `data_dir` from Settings; until that answers, or if it fails, none is shown.
  useEffect(() => {
    if (dataDir !== undefined) return;
    void readSettings(api).then((result) => {
      if (!mounted.current || !result.ok) return;
      holdDataDir(result.body.data_dir);
      setDataDir(result.body.data_dir);
    });
  }, [api, connection.state, dataDir]);

  useLayoutEffect(() => {
    draft$.current = draft;
    openPath$.current = openPath;
  });

  /** One read of the open file. A draft is never replaced: while one exists the read is dropped. */
  const refetchFile = useCallback(
    async (path: string): Promise<void> => {
      fileSeq.current += 1;
      const mine = fileSeq.current;
      const result = await readFile(api, path);
      if (!mounted.current || mine !== fileSeq.current || draft$.current !== undefined) return;
      if (result.ok) setFile(result.body);
      setFileError(result.ok ? undefined : unreadOf(result));
    },
    [api],
  );
  // The open file is read when it opens, and again when the feed says memory changed, while no edit is under way.
  const editing = draft !== undefined;
  useEffect(() => {
    if (openPath !== null && !editing) void refetchFile(openPath);
  }, [refetchFile, openPath, editing, feedMark]);

  // The kernel cannot be asked: the store says so (`reach.offline`), or the tree's own read got no answer.
  const noAnswer = isDown(treeError);
  const offline = reach.offline || noAnswer;
  // Exactly one band on screen: the shell's when it shows one, else this screen's own for a read nobody answered.
  const ownBand = noAnswer && !reach.shellBand;

  // The count line belongs to the title bar: it goes to `held.ts`, which `MemorySubtitle` (index.tsx) reads. Nothing
  // is shown until a tree has answered; the line is cleared when the screen goes, so no other screen inherits it.
  const subtitleLine =
    tree === undefined ? "" : fileCount(tree) === 0 ? countText(0) : draft !== undefined ? (conflict !== undefined ? "Changed since you opened it" : "Edit") : countText(fileCount(tree));
  const subtitle = subtitleLine === "" ? "" : withLastKnown(subtitleLine, offline);
  useLayoutEffect(() => {
    setMemorySubtitle(subtitle);
  }, [subtitle]);
  useLayoutEffect(() => () => setMemorySubtitle(""), []);

  usePlaceName(openPath === null ? undefined : `memory/${openPath}`, undefined, openPath === null ? undefined : { kind: "memory_file", id: openPath });

  // ---- moving between views -------------------------------------------------------------------------------------

  const announce = useCallback((text: string): void => setAnnouncement(text), []);
  const open = useCallback((path: string): void => {
    fileSeq.current += 1;
    setFile(undefined);
    setFileError(undefined);
    setDeleteError(undefined);
    setOpenPath(path);
  }, [setOpenPath]);
  const closeFile = useCallback((): void => {
    if (openPath !== null) focusAfter.current = `[data-testid="${IDS.fileButton}"][data-path="${CSS.escape(openPath)}"]`;
    fileSeq.current += 1;
    setOpenPath(null);
    setFile(undefined);
    setFileError(undefined);
  }, [openPath, setOpenPath]);
  const startEdit = useCallback((): void => {
    if (file === undefined || offline || draft$.current !== undefined || deleteInFlight.current) return;
    // An edit set aside is taken up again; it keeps the version it started from, so a save still finds a conflict.
    setAside(null);
    if (heldEdit === undefined) setDraft(openDraft(file));
    setConflict(undefined);
    setSaveError(undefined);
    setOpenedAt(Date.now());
    focusAfter.current = `[data-testid="${IDS.textarea}"]`;
  }, [file, offline, setDraft, setAside, heldEdit]);
  /** Up to the file by the breadcrumb: a changed edit is set aside, never dropped (only Cancel drops it). */
  const upFromEditor = (): void => {
    if (draft === undefined || !isDirty(draft)) {
      leaveEditor();
      return;
    }
    setAside(draft.path);
    setSaveError(undefined);
    focusAfter.current = `[data-testid="${IDS.edit}"]`;
    announce("Your unsaved edit is kept. Edit opens it again.");
  };
  const leaveEditor = useCallback((): void => {
    setDraft(undefined);
    setConflict(undefined);
    setSaveError(undefined);
    focusAfter.current = `[data-testid="${IDS.edit}"]`;
  }, [setDraft]);

  // Focus goes where the view that replaced the control says, once that view is drawn.
  useLayoutEffect(() => {
    const selector = focusAfter.current;
    if (selector === null) return;
    const el = rootRef.current?.querySelector<HTMLElement>(selector);
    // The control is not drawn yet: ask again after the next render. One that is drawn but off (the kernel is away) is not owed focus later.
    if (el === null || el === undefined) return;
    focusAfter.current = null;
    if ((el as HTMLButtonElement).disabled !== true) el.focus({ preventScroll: true });
  });

  // ---- save -----------------------------------------------------------------------------------------------------

  const pushToast = (toast: Omit<ToastItem, "id">): void => {
    toastSeq.current += 1;
    setToasts((all) => [...all, { ...toast, id: `memory-toast-${toastSeq.current}` }]);
  };

  const save = async (): Promise<void> => {
    if (draft === undefined || offline || saveInFlight.current || !isDirty(draft)) return;
    saveInFlight.current = true;
    setSaving(true);
    setSaveError(undefined);
    const sent = contentToSend(draft);
    const result = await writeFile(api, { path: draft.path, content: sent, base_hash: draft.baseHash });
    saveInFlight.current = false;
    if (!mounted.current) {
      // Saved after the owner had moved on: the edit is over, unless they came back and typed more.
      if (result.ok) setDraft((now) => (now?.text === draft.text ? undefined : now), draft.path);
      return;
    }
    setSaving(false);
    if (result.ok) {
      const hash = (result.body as Partial<MemoryWriteResponse>).content_hash;
      // Back to the file view with the version the kernel answered with (read again if it named none).
      setFile(typeof hash === "string" ? { path: draft.path, content: sent, content_hash: hash } : undefined);
      setFileError(undefined);
      setDraft(undefined);
      setConflict(undefined);
      focusAfter.current = `[data-testid="${IDS.edit}"]`;
      pushToast({
        status: { state: "ok", verified: { at: modifiedText((result.body as Partial<MemoryWriteResponse>).modified ?? new Date().toISOString()) } },
        title: `Saved memory/${draft.path}.`,
        body: typeof hash === "string" ? `Version ${versionOf(hash)}.` : "",
      });
      void refetchTree();
      return;
    }
    if (result.status === 409 && !isConflictBody(result.body)) {
      // A 409 that does not carry both versions cannot show them: it is a refusal like any other.
      const failure = failed(result, SAVE_STEP);
      setSaveError(failure);
      announce(failure.text);
      return;
    }
    if (result.status === 409) {
      setConflict(result.body as MemoryConflictError);
      focusAfter.current = `[data-testid="${IDS.conflict}"]`;
      announce("Not saved. The file changed since you opened it. Both versions are shown.");
    } else {
      const failure = failed(result, SAVE_STEP);
      setSaveError(failure);
      announce(failure.text);
    }
  };

  // ---- delete (a skill file only, D52) -------------------------------------------------------------------------

  /** Delete asks first: the confirm names the file and remembers the version the owner is reading. */
  const askDelete = (): void => {
    if (file === undefined || offline || deleteInFlight.current || !isSkillPath(file.path)) return;
    setDeleteError(undefined);
    setDeleteAsk({ path: file.path, hash: file.content_hash });
  };

  const confirmDelete = async (path: string, hash: string): Promise<void> => {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setDeleteError(undefined);
    const result = await deleteFile(api, { path, base_hash: hash });
    deleteInFlight.current = false;
    if (!mounted.current) return;
    setDeleting(false);
    // The view is the deleted file's only while it is still the one open (Edit is off while a delete is on its way).
    const stillOpen = openPath$.current === path;
    if (result.ok) {
      // Only now does the row leave: the file view closes, focus goes to the tree, and the tree is read again.
      if (stillOpen) {
        fileSeq.current += 1;
        setOpenPath(null);
        setFile(undefined);
        setFileError(undefined);
        focusAfter.current = `[data-testid="${IDS.fileButton}"]`;
      }
      setTree((last) => (last === undefined ? last : { agents: last.agents.map((a) => ({ ...a, files: a.files.filter((f) => f.path !== path) })), shared: last.shared }));
      const text = `Deleted memory/${printable(path)}. A copy is kept at memory/${printable(result.body.backup)}.`;
      pushToast({ status: { state: "ok", verified: { at: modifiedText(new Date().toISOString()) } }, title: `Deleted memory/${printable(path)}.`, body: `A copy is kept at memory/${printable(result.body.backup)}.` });
      announce(text);
      void refetchTree();
      return;
    }
    if (result.status === 409 && isConflictBody(result.body)) {
      // Changed since it was opened: nothing was deleted, and the text on disk now is what the view shows.
      if (stillOpen) {
        fileSeq.current += 1;
        setFile({ path, content: result.body.current_content, content_hash: result.body.current_hash });
        setFileError(undefined);
        setDeleteError({ text: DELETE_CONFLICT_TEXT });
      }
      announce(DELETE_CONFLICT_TEXT);
      void refetchTree();
      return;
    }
    const failure = failed(result, DELETE_STEP);
    if (failure.report.happened === "unknown") {
      // Sent, but no answer in time or a 2xx the screen does not recognise: the file may be gone. Say so, and read
      // the tree (and the open file) again so what is shown is what is on disk, never a row a retry finds missing.
      if (stillOpen) {
        setDeleteError(failure);
        void refetchFile(path);
      }
      announce(failure.text);
      void refetchTree();
      return;
    }
    if (stillOpen) setDeleteError(failure);
    announce(failure.text);
  };

  // ---- restore (a kept copy of a skill, D322) ------------------------------------------------------------------

  /** `replaceHash`: the newer file the owner agreed to replace. */
  const restore = async (copy: string, replaceHash?: string): Promise<void> => {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    setRestoring(true);
    setDeleteError(undefined);
    const result = await restoreFile(api, { path: copy, ...(replaceHash === undefined ? {} : { replace_hash: replaceHash }) });
    deleteInFlight.current = false;
    if (!mounted.current) return;
    setRestoring(false);
    const stillOpen = openPath$.current === copy;
    if (result.ok) {
      const kept = result.body.backup === undefined ? "" : `The file it replaced is kept at memory/${printable(result.body.backup)}.`;
      const title = `Restored memory/${printable(result.body.path)}.`;
      pushToast({ status: { state: "ok", verified: { at: modifiedText(new Date().toISOString()) } }, title, body: kept });
      announce(`${title} ${kept}`.trim());
      if (stillOpen) {
        open(result.body.path);
        focusAfter.current = `[data-testid="${IDS.edit}"]`;
      }
    } else if (result.status === 409 && isNewerFile(result.body)) {
      if (stillOpen) setRestoreAsk({ copy, hash: result.body.current_hash });
    } else {
      const failure = failed(result, RESTORE_STEP);
      if (stillOpen) setDeleteError(failure);
      announce(failure.text);
    }
    void refetchTree();
  };

  const copyMine = async (): Promise<void> => {
    if (draft === undefined) return;
    try {
      await navigator.clipboard.writeText(contentToSend(draft));
      announce("Copied your version to the clipboard.");
    } catch {
      announce("Could not copy. Select the text under Your edit and copy it.");
    }
  };
  const discardMine = (): void => {
    if (conflict !== undefined && draft !== undefined) {
      // The disk's text is what the file view shows now.
      fileSeq.current += 1;
      setFile({ path: draft.path, content: conflict.current_content, content_hash: conflict.current_hash });
      setFileError(undefined);
    }
    leaveEditor();
    announce("Your edit was discarded. The file on disk is unchanged.");
    void refetchTree();
  };
  const editOnTop = (): void => {
    if (draft === undefined || conflict === undefined) return;
    const next = draftOnTop(draft, conflict);
    if (next === null) return;
    fileSeq.current += 1;
    setFile({ path: draft.path, content: conflict.current_content, content_hash: conflict.current_hash });
    setDraft(next);
    setConflict(undefined);
    setSaveError(undefined);
    setOpenedAt(Date.now());
    focusAfter.current = `[data-testid="${IDS.textarea}"]`;
    announce("Editing on top of the current version. Your added lines were carried over.");
  };
  const backToEditing = (): void => {
    setConflict(undefined);
    focusAfter.current = `[data-testid="${IDS.textarea}"]`;
  };

  // ---- ⌘K ------------------------------------------------------------------------------------------------------------

  const mode = draft !== undefined ? (conflict !== undefined ? "conflict" : "edit") : openPath !== null ? "file" : "tree";
  const paths = tree === undefined ? [] : fileOrder(tree);
  const openFromPalette = useCallback(
    (path: string): void => {
      open(path);
      focusAfter.current = `[data-testid="${IDS.fileButton}"][data-path="${CSS.escape(path)}"]`;
    },
    [open],
  );
  useMemoryCommands(registry, { files: paths, viewing: mode === "file" && openPath !== null ? openPath : undefined, offline }, { open: openFromPalette, edit: startEdit });

  // ---- the keys ---------------------------------------------------------------------------------------------------------

  const latest = useRef({ mode, dirty: draft !== undefined && isDirty(draft), closeFile, leaveEditor });
  useLayoutEffect(() => {
    latest.current = { mode, dirty: draft !== undefined && isDirty(draft), closeFile, leaveEditor };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isComposingKey(event)) return;
      // Nothing runs behind an open dialog (the kill switch's confirm is `aria-modal`) or the ⌘K palette.
      if (document.querySelector('[aria-modal="true"], [data-testid="command-palette"]') !== null) return;
      const now$ = latest.current;
      if (event.key === "Escape") {
        // From the file view back to the tree; from an unchanged editor back to the file view. A changed editor keeps its text.
        if (now$.mode === "file") {
          event.preventDefault();
          now$.closeFile();
        } else if (now$.mode === "edit" && !now$.dirty) {
          event.preventDefault();
          now$.leaveEditor();
        }
        return;
      }
      if (now$.mode === "edit" || now$.mode === "conflict" || isEditableTarget(event.target)) return;
      let delta: 1 | -1;
      switch (event.key) {
        case "j":
          delta = 1;
          break;
        case "ArrowDown":
          delta = 1;
          break;
        case "k":
          delta = -1;
          break;
        case "ArrowUp":
          delta = -1;
          break;
        default:
          return;
      }
      const root = rootRef.current;
      if (root === null) return;
      const buttons = [...root.querySelectorAll<HTMLElement>(`[data-testid="${IDS.fileButton}"]`)];
      if (buttons.length === 0) return;
      const active = document.activeElement;
      const at = buttons.findIndex((el) => el === active);
      // The arrows scroll a file's text when it has focus: they move between files only from the tree or from nowhere.
      if (event.key.startsWith("Arrow") && at === -1 && active !== null && active !== document.body) return;
      event.preventDefault();
      const next = at === -1 ? buttons[0] : buttons[Math.min(buttons.length - 1, Math.max(0, at + delta))];
      next?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // ---- render -----------------------------------------------------------------------------------------------------------

  if (tree === undefined) {
    if (treeError === undefined) return <MemoryLoading announcement={announcement} offline={offline} />;
    return <MemoryFailure error={treeError} announcement={announcement} offline={offline} band={ownBand} onRetry={() => void refetchTree()} />;
  }
  if (fileCount(tree) === 0) {
    return (
      <MemoryEmpty
        dataDir={dataDir}
        home={home}
        announcement={announcement}
        offline={offline}
        band={ownBand}
        showArchived={showArchived}
        onShowArchived={setShowArchived}
        onAsk={() => {
          window.location.hash = "#/chat";
        }}
      />
    );
  }

  const stale =
    treeError === undefined || isDown(treeError) ? null : (
      <ReadFailure latest={treeError} step={READ_MEMORY}>
        {(why) => (
          <p className="memory-stale" role="status" data-testid={IDS.stale}>
            {`This tree is from the last read that answered; the latest one failed: ${why}.`}
          </p>
        )}
      </ReadFailure>
    );
  const toastStack = <ToastStack toasts={toasts} onDismiss={(id) => setToasts((all) => all.filter((t) => t.id !== id))} />;

  if (draft !== undefined && conflict !== undefined) {
    return (
      <MemoryFrame state="conflict" announcement={announcement} offline={offline} band={ownBand} rootRef={rootRef}>
        <ConflictView draft={draft} conflict={conflict} openedAt={openedAt} offline={offline} now={now} onBack={backToEditing} onDiscard={discardMine} onCopy={() => void copyMine()} onEditOnTop={editOnTop} />
        {toastStack}
      </MemoryFrame>
    );
  }
  if (draft !== undefined) {
    return (
      <MemoryFrame state="edit" announcement={announcement} offline={offline} band={ownBand} rootRef={rootRef}>
        {stale}
        <MemoryEditor
          draft={draft}
          dataDir={dataDir}
          home={home}
          version={versionOf(draft.baseHash)}
          saving={saving}
          offline={offline}
          saveError={saveError}
          textareaRef={textareaRef}
          onChange={(text) => {
            setDraft((d) => (d === undefined ? d : { ...d, text }));
            setSaveError(undefined);
          }}
          onCancel={leaveEditor}
          onUp={upFromEditor}
          onSave={() => void save()}
        />
        {toastStack}
      </MemoryFrame>
    );
  }

  const state: MemoryState = openPath === null ? "populated" : "file";
  const tabPath = activePath !== null && paths.includes(activePath) ? activePath : openPath !== null && paths.includes(openPath) ? openPath : paths[0];
  return (
    <MemoryFrame state={state} announcement={announcement} offline={offline} band={ownBand} rootRef={rootRef}>
      {stale}
      <div className="memory-split">
        <MemoryTree tree={tree} dataDir={dataDir} home={home} openPath={openPath ?? undefined} tabPath={tabPath} offline={offline} now={now} roster={roster} showArchived={showArchived} onShowArchived={setShowArchived} onOpen={open} onFocused={setActivePath} />
        <div className="memory-pane">
          {openPath === null ? (
            <MemoryOverview tree={tree} dataDir={dataDir} home={home} roster={roster} />
          ) : (
            <>
              {heldEdit === undefined ? null : (
                <p className="memory-stale" role="status" data-testid="memory-edit-aside">
                  You have an unsaved edit of this file. Edit opens it again.
                </p>
              )}
              {hasOldManual(entryOf(tree, openPath)) ? (
                <p className="memory-stale" data-testid={IDS.oldManual}>
                  {OLD_MANUAL_TEXT}
                </p>
              ) : null}
              <FileView
                key={openPath}
                path={openPath}
                dataDir={dataDir}
                home={home}
                entry={entryOf(tree, openPath)}
                file={file}
                readError={fileError}
                offline={offline}
                now={now}
                editRef={editRef}
                onEdit={startEdit}
                onRetry={() => void refetchFile(openPath)}
                onDelete={isSkillPath(openPath) ? askDelete : undefined}
                onRestore={restoredPath(openPath) === undefined ? undefined : () => void restore(openPath)}
                restoring={restoring}
                deleting={deleting}
                deleteError={deleteError}
              />
            </>
          )}
        </div>
      </div>
      {toastStack}
      {restoreAsk === null ? null : (
        <Dialog
          kind="confirm"
          title="Replace the newer file?"
          description={<>memory/{printable(restoredPath(restoreAsk.copy) ?? "")} exists again. Restoring puts the older text in its place. The kernel keeps a copy of the newer one first.</>}
          action={{
            label: "Replace",
            onAction: () => {
              const ask = restoreAsk;
              setRestoreAsk(null);
              void restore(ask.copy, ask.hash);
            },
          }}
          cancelLabel="Keep the newer file"
          onCancel={() => {
            setRestoreAsk(null);
            focusAfter.current = `[data-testid="${IDS.restore}"]`;
          }}
        />
      )}
      {deleteAsk === null ? null : (
        <Dialog
          kind="confirm"
          title="Delete this skill?"
          description={
            <>
              memory/{printable(deleteAsk.path)} is deleted. The kernel keeps a copy beside it first, so it can be restored. Nothing is deleted if the file changed since you opened it.
            </>
          }
          action={{
            label: "Delete",
            onAction: () => {
              const ask = deleteAsk;
              setDeleteAsk(null);
              void confirmDelete(ask.path, ask.hash);
            },
          }}
          onCancel={() => {
            setDeleteAsk(null);
            focusAfter.current = `[data-testid="${IDS.delete}"]`;
          }}
        />
      )}
    </MemoryFrame>
  );
}
