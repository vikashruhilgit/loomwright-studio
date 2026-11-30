// The Draft / Live choice on a held playbook enable (phase 8 item 23c, D50):
// the owner's one decision of how the playbook runs once enabled. Draft is
// preselected; Live is chosen only by the owner's own click or arrow key on a
// native radio, never by default and never by anything the approval's payload
// or display says. The choice is offered only when the playbooks listing reads
// the held playbook as `draft`: while that read is pending, failed, or lacks the
// playbook, the card says its mode is unknown and offers no choice, because the
// kernel's Draft is "change no mode" and an earlier owner Live survives edits.
// The screen sends `mode: "live"` with Allow once only when
// Live is chosen (`ApproveBody.mode`); Draft sends `{decision}` alone, as before.
//
// A labelled native radio group (`<fieldset>` + `<legend>`, two
// `<input type="radio">` sharing one name), the idiom `RepoPolicyCard.tsx`
// uses: Tab enters the group at the checked option, and the arrow keys move
// between the two. While a radio has focus the screen's decision keys (A, ⇧A,
// D) do nothing (`isEditableTarget` in `ApprovalsScreen.tsx`): the owner decides
// with the Allow once button, or with A once focus leaves the group.
//
// The card swaps the choice for a sentence (and back) when the listing changes
// under it. Each of the three takes `focusLost`: on unmount it sets it when focus
// was inside, so the screen can focus whatever replaced it instead of <body>, and
// each takes `rootRef`, the element that screen focuses (the sentences are
// `tabIndex={-1}`: focusable by the screen, never a Tab stop).
//
// `approvals.css` has no rules for it yet, so its layout is a few inline token
// styles; the text classes are the screen's own.
import { useCallback, useId, useLayoutEffect, useRef } from "react";
import type { CSSProperties, RefObject } from "react";
import type { Approval, PlaybookListing } from "../../api/contract";
import { payloadTool } from "./kernel-mirror";
import { approvalSubject } from "./subject";

/** The modes the card offers: `draft` (Allow once changes no mode) or `live`. */
export type EnableMode = "draft" | "live";

/** The enable tool the rail holds (`KERNEL_APPLIED_ACTIONS`): the only approval the card offers a mode on. */
const ENABLE_TOOL = "mcp__kernel__kernel_playbook_enable";

/** The group's legend. */
export const ENABLE_MODE_LEGEND = "When enabled, run it as";
/** What Draft means, beside its option. */
export const DRAFT_MEANS = "Draft: it does the work, but every outward call (a post, a push, a message) is recorded as a draft for you to read. Nothing is sent.";
/** What Live means, shown beside its option before it is chosen. */
export const LIVE_MEANS = "Live: the playbook acts for real. Its outward calls go through the approval gate instead of being recorded as drafts.";
/** Said instead of the choice when the playbook is already Live (an earlier owner set). */
export const ALREADY_LIVE = "This playbook is already Live: you set it earlier, so Allow once enables it live. Its outward calls go through the approval gate.";

/** Whether `a` is a held playbook enable, read from the payload's `tool` (the rail's `{tool, input, cwd}`). */
export function isEnableApproval(a: Approval): boolean {
  return payloadTool(a.payload) === ENABLE_TOOL;
}

/** Said instead of the choice while the playbooks listing has not answered yet: no choice, and Allow once sends no mode. */
export const READING_MODE = "Reading this playbook's mode… Until it is read there is no Draft / Live choice here: Allow once now enables it in whatever mode it already has (Draft, unless you set it Live earlier).";
/** Said instead of the choice when the listing failed, or does not list the playbook: no choice, and Allow once sends no mode. */
export const MODE_UNREAD = "Couldn't read this playbook's mode, so there is no Draft / Live choice here. Allow once enables it in whatever mode it already has (Draft, unless you set it Live earlier).";

/** The screen's read of `GET /playbooks`, as the card needs it: the last answer's list and whether a read is in flight or failed. */
export interface PlaybooksRead {
  /** The last `ok` answer's playbooks; `undefined` until the kernel has answered. */
  readonly playbooks: readonly PlaybookListing[] | undefined;
  /** A read is in flight (or has not started). */
  readonly loading: boolean;
  /** The last read failed (the store keeps this until a read answers `ok`, so it holds while a retry is in flight). */
  readonly failed: boolean;
}

/**
 * What the card knows of a held enable's playbook mode, from the kernel's listing (never from the payload or its
 * display). Only `draft` offers the Draft / Live choice; `live` (an earlier owner `set mode live`) says it is
 * already Live; `reading` (no answer yet, a retry in flight after a failed read, or the playbook missing while a
 * read is in flight) and `unread` (the last read failed, even with an earlier good list kept, the listing lacks the
 * playbook, the payload names none, or the mode is neither) say the mode is unknown. In every state but `draft`, Allow once sends no mode, which the kernel reads as "change no mode".
 * `undefined` for anything but a held enable.
 */
export type HeldEnableMode = "draft" | "live" | "reading" | "unread";

export function heldEnableMode(a: Approval, read: PlaybooksRead): HeldEnableMode | undefined {
  if (!isEnableApproval(a)) return undefined;
  const subject = approvalSubject(a);
  if (subject?.kind !== "playbook") return "unread";
  // The store keeps the last good list beside a later read's error (and keeps the error while a retry is in flight):
  // a failed read never trusts that list, so it offers no choice until a read answers again.
  if (read.failed) return read.loading ? "reading" : "unread";
  if (read.playbooks === undefined) return "reading";
  const listed = read.playbooks.find((p) => p.id === subject.id);
  if (listed === undefined) return read.loading ? "reading" : "unread";
  return listed.mode === "live" ? "live" : listed.mode === "draft" ? "draft" : "unread";
}

/** What the card's mode slot shares: where the screen hears that focus left with an unmount, and the root it focuses in place. */
export interface ModeSlotFocus {
  /** Set on unmount when focus was inside this element; the screen reads and clears it. */
  readonly focusLost?: RefObject<boolean>;
  /** This element's root, for the screen to focus when it replaces one that held focus. */
  readonly rootRef?: RefObject<HTMLElement | null>;
}

/**
 * The callback ref for one mode-slot element: it keeps `rootRef` on the element while mounted, and on unmount sets
 * `focusLost` when focus was inside it (a layout cleanup runs before the node leaves the DOM, so a focused descendant
 * is still `activeElement`). Mount and unmount only: a re-render records nothing and moves no focus.
 */
function useModeSlot<T extends HTMLElement>({ focusLost, rootRef }: ModeSlotFocus): (el: T | null) => void {
  const own = useRef<T | null>(null);
  useLayoutEffect(() => {
    const el = own.current;
    return () => {
      if (focusLost !== undefined && el !== null && el.contains(document.activeElement)) focusLost.current = true;
    };
    // Mount and unmount only: the screen's refs are stable for the card's life.
  }, []);
  return useCallback(
    (el: T | null) => {
      own.current = el;
      if (rootRef !== undefined) rootRef.current = el;
    },
    [rootRef],
  );
}

const GROUP: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-2)", margin: 0, padding: 0, border: 0 };
const OPTION: CSSProperties = { display: "flex", alignItems: "flex-start", gap: "var(--space-2)" };

export interface EnableModeChoiceProps extends ModeSlotFocus {
  /** The mode the owner chose; absent until they pick one, which reads as Draft (the preselected default). */
  readonly value?: EnableMode | undefined;
  readonly onChange: (mode: EnableMode) => void;
  /** A decision is in flight: the choice can't change under it. */
  readonly disabled?: boolean;
}

/** The Draft / Live radio group for a pending enable. Draft is checked until the owner picks Live. */
export function EnableModeChoice({ value = "draft", onChange, disabled = false, focusLost, rootRef }: EnableModeChoiceProps) {
  const name = useId();
  const ref = useModeSlot<HTMLDivElement>({ focusLost, rootRef });
  const options: readonly { readonly mode: EnableMode; readonly label: string; readonly means: string }[] = [
    { mode: "draft", label: "Draft", means: DRAFT_MEANS },
    { mode: "live", label: "Live", means: LIVE_MEANS },
  ];
  return (
    <div className="approvals-well" data-testid="enable-mode" ref={ref}>
      <fieldset style={GROUP}>
        <legend className="approvals-label">{ENABLE_MODE_LEGEND}</legend>
        {options.map((o) => (
          <label key={o.mode} style={OPTION}>
            <input
              type="radio"
              name={name}
              value={o.mode}
              checked={value === o.mode}
              disabled={disabled}
              onChange={() => onChange(o.mode)}
              data-testid={`enable-mode-${o.mode}`}
            />
            <span>
              <b>{o.label}</b>
              <span className="approvals-note" style={{ display: "block" }}>
                {o.means}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** What the card says instead of the choice while the held playbook's mode is being read, or could not be read: no choice, and Allow once sends no mode. */
export function EnableModeUnknown({ reading, focusLost, rootRef }: { readonly reading: boolean } & ModeSlotFocus) {
  const ref = useModeSlot<HTMLParagraphElement>({ focusLost, rootRef });
  return (
    <p className="approvals-will" data-testid={reading ? "enable-mode-reading" : "enable-mode-unread"} ref={ref} tabIndex={-1}>
      {reading ? READING_MODE : MODE_UNREAD}
    </p>
  );
}

/** What the card says instead of the choice when the playbook is already Live: no choice, and Allow once sends no mode. */
export function EnableAlreadyLive({ focusLost, rootRef }: ModeSlotFocus = {}) {
  const ref = useModeSlot<HTMLParagraphElement>({ focusLost, rootRef });
  return (
    <p className="approvals-will" data-testid="enable-mode-already-live" ref={ref} tabIndex={-1}>
      {ALREADY_LIVE}
    </p>
  );
}
