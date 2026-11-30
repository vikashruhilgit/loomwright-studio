// The Draft / Live choice on a held playbook enable (phase 8 item 23c, D50):
// the owner's one decision of how the playbook runs once enabled. Draft is
// preselected; Live is chosen only by the owner's own click or arrow key on a
// native radio, never by default and never by anything the approval's payload
// or display says. The screen sends `mode: "live"` with Allow once only when
// Live is chosen (`ApproveBody.mode`); Draft sends `{decision}` alone, as before.
//
// A labelled native radio group (`<fieldset>` + `<legend>`, two
// `<input type="radio">` sharing one name), the idiom `RepoPolicyCard.tsx`
// uses: Tab enters the group at the checked option, and the arrow keys move
// between the two. While a radio has focus the screen's decision keys (A, ⇧A,
// D) do nothing (`isEditableTarget` in `ApprovalsScreen.tsx`): the owner decides
// with the Allow once button, or with A once focus leaves the group.
//
// `approvals.css` has no rules for it yet, so its layout is a few inline token
// styles; the text classes are the screen's own.
import { useId } from "react";
import type { CSSProperties } from "react";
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

/**
 * Whether the playbook a held enable names is already `live` in the kernel's listing (an earlier owner `set mode
 * live`): then the card offers no choice and Allow once sends no mode. `false` when the listing is unread, refused
 * or lacks the playbook: the choice is shown, Draft preselected.
 */
export function heldPlaybookIsLive(a: Approval, playbooks: readonly PlaybookListing[] | undefined): boolean {
  if (!isEnableApproval(a)) return false;
  const subject = approvalSubject(a);
  if (subject?.kind !== "playbook") return false;
  return playbooks?.find((p) => p.id === subject.id)?.mode === "live";
}

const GROUP: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-2)", margin: 0, padding: 0, border: 0 };
const OPTION: CSSProperties = { display: "flex", alignItems: "flex-start", gap: "var(--space-2)" };

export interface EnableModeChoiceProps {
  /** The mode the owner chose; absent until they pick one, which reads as Draft (the preselected default). */
  readonly value?: EnableMode | undefined;
  readonly onChange: (mode: EnableMode) => void;
  /** A decision is in flight: the choice can't change under it. */
  readonly disabled?: boolean;
}

/** The Draft / Live radio group for a pending enable. Draft is checked until the owner picks Live. */
export function EnableModeChoice({ value = "draft", onChange, disabled = false }: EnableModeChoiceProps) {
  const name = useId();
  const options: readonly { readonly mode: EnableMode; readonly label: string; readonly means: string }[] = [
    { mode: "draft", label: "Draft", means: DRAFT_MEANS },
    { mode: "live", label: "Live", means: LIVE_MEANS },
  ];
  return (
    <div className="approvals-well" data-testid="enable-mode">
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

/** What the card says instead of the choice when the playbook is already Live: no choice, and Allow once sends no mode. */
export function EnableAlreadyLive() {
  return (
    <p className="approvals-will" data-testid="enable-mode-already-live">
      {ALREADY_LIVE}
    </p>
  );
}
