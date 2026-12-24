// The shared playbook policy editor: the rows a playbook's owner-settable policy
// is shown as, and the one inline editor both Chat's playbook card and the
// Playbooks screen set a field through. It takes everything it needs as props
// (the row, `busy`, `held`, `onConfirm`, `onCancel`) and never reaches into a
// caller's state or the kernel: the caller owns the write, and a pending write
// is `held`, which freezes the editor until the kernel answers. Every kernel
// string is a React text child only.
import { useId, useState } from "react";
import type { PlaybookListing } from "../../api/contract";
import { Button } from "../Button/Button";
import { SelectField, TextField } from "../Input/Input";
import "./PlaybookPolicy.css";

/** "proposed" when Wright set a value, "set by owner" when the owner did, nothing otherwise. */
export function provenance(setBy: string | null): string {
  if (setBy === "wright") return "proposed";
  if (setBy === "owner") return "set by owner";
  return "";
}

/**
 * The owner-settable policy fields the Chat card edits, by the kernel's own names. With
 * `READ_ONLY_POLICY_FIELDS` (the rows Chat's card shows but does not edit) they are exactly the kernel's `PLAYBOOK_POLICY_FIELDS`
 * (kernel/src/playbooks/store.ts), in its order; kernel/test/console-contract.test.ts
 * reads this file as text and pins that.
 */
export const POLICY_FIELDS = ["dedupe_key", "priority", "model", "token_limit"] as const;
/**
 * Kernel policy fields the Chat card shows but does not edit. `mode`: the kernel takes the
 * owner's `live` only on a playbook enabled at its version (else `live_needs_enable`) and
 * stores it as the next version, a draft again; an agent's `live` is refused
 * `live_mode_owner_only`. The Playbooks screen edits it through `modePolicyRow`.
 * `merge_requirement` (migration 21): shown through `mergeRequirementPolicyRow`; the kernel takes
 * it from the owner's `set` and refuses an enable looser than the playbook's repo, and the
 * editor for it comes with a later item. `pr_claim` (28l, migration 37): not on Chat's card; the
 * Playbooks screen shows it in the detail's Policy rows and edits it through `prClaimPolicyRow`.
 */
export const READ_ONLY_POLICY_FIELDS = ["mode", "merge_requirement", "pr_claim"] as const;
export type PolicyField = (typeof POLICY_FIELDS)[number];
/** Every field the kernel's `POST /playbooks/:id/set` takes: what a row can be for. */
export type KernelPolicyField = PolicyField | (typeof READ_ONLY_POLICY_FIELDS)[number];

/** What the Model row reads with no model: the kernel refuses a dry run without one. */
export const MODEL_NOT_SET = "not set: needed before a dry run";

/** One choice of a select row. A disabled one is shown, never selectable. */
export interface PolicyOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

/** One settable row (of `F`, every kernel policy field by default): its label, the value as shown, and what its editor starts with. */
export interface PolicyRow<F extends KernelPolicyField = KernelPolicyField> {
  readonly field: F;
  readonly label: string;
  /** The row's name in its controls' accessible names ("Edit model", "Set model"). */
  readonly name: string;
  readonly shown: string;
  /** No value is set: the row shows its not-set words and no provenance, whatever `shown` reads. */
  readonly unset: boolean;
  readonly setBy: string | null;
  readonly mono: boolean;
  /** The editor's first value. */
  readonly draft: string;
  /** The line under the controls (a select row's too, as Mode's). */
  readonly hint: string | null;
  /** A select row's choices; `null` is a text row. */
  readonly options: readonly PolicyOption[] | null;
}

/** Priority's three values (the kernel's `PLAYBOOK_PRIORITIES`); the row names no default. */
const PRIORITY_OPTIONS: readonly PolicyOption[] = [
  { value: "low", label: "low" },
  { value: "normal", label: "normal" },
  { value: "high", label: "high" },
];

/**
 * The kernel stores a dedupe key as a JSON list of field names; its editor
 * takes them comma-separated (`parseOwnerPolicyValue`). The spec is untrusted
 * and read by type only: anything but a list of strings is offered as-is.
 */
function dedupeDraft(spec: string | null): string {
  if (spec === null) return "";
  try {
    const parsed: unknown = JSON.parse(spec);
    if (Array.isArray(parsed) && parsed.every((f) => typeof f === "string")) return parsed.join(", ");
  } catch {
    // Not JSON: offer the text as the kernel sent it.
  }
  return spec;
}

/** The four rows Chat's card edits, in `POLICY_FIELDS` order. An unset value reads "not set", never a default. */
export function policyRows(playbook: PlaybookListing): readonly PolicyRow<PolicyField>[] {
  return [
    {
      field: "dedupe_key",
      label: "Dedupe key",
      name: "dedupe key",
      shown: playbook.dedupe_key_spec ?? "not set",
      unset: playbook.dedupe_key_spec === null,
      setBy: playbook.dedupe_key_set_by,
      mono: true,
      draft: dedupeDraft(playbook.dedupe_key_spec),
      hint: "comma-separated fields; none clears it",
      options: null,
    },
    {
      field: "priority",
      label: "Priority",
      name: "priority",
      shown: playbook.priority_set_by === null ? "not set" : playbook.priority,
      unset: playbook.priority_set_by === null,
      setBy: playbook.priority_set_by,
      mono: false,
      draft: playbook.priority,
      hint: null,
      options: PRIORITY_OPTIONS,
    },
    {
      field: "model",
      label: "Model",
      name: "model",
      shown: playbook.model ?? MODEL_NOT_SET,
      unset: playbook.model === null,
      setBy: playbook.model_set_by,
      mono: false,
      draft: playbook.model ?? "",
      hint: "none clears it",
      options: null,
    },
    {
      field: "token_limit",
      label: "Token limit per day",
      name: "token limit per day",
      shown: playbook.token_limit_per_day === null ? "not set" : String(playbook.token_limit_per_day),
      unset: playbook.token_limit_per_day === null,
      setBy: playbook.token_limit_set_by,
      mono: false,
      draft: playbook.token_limit_per_day === null ? "" : String(playbook.token_limit_per_day),
      hint: "none clears it",
      options: null,
    },
  ];
}

/**
 * The `mode` row, which only the Playbooks screen edits (Chat's card shows it
 * read-only). It offers `draft` and `live`, both selectable: the kernel takes the
 * owner's `live` on an enabled playbook and refuses it otherwise
 * (`live_needs_enable`), so a refusal is the kernel's to word. The screen asks the
 * owner to confirm before it sends `live`. This is the only home of the options.
 */
export function modePolicyRow(playbook: PlaybookListing): PolicyRow<"mode"> {
  return {
    field: "mode",
    label: "Mode",
    name: "mode",
    shown: playbook.mode_set_by === null ? "not set" : playbook.mode,
    unset: playbook.mode_set_by === null,
    setBy: playbook.mode_set_by,
    mono: false,
    draft: playbook.mode,
    hint: "draft records outward calls and sends none; live sends them through the approval gate",
    options: [
      { value: "draft", label: "draft" },
      { value: "live", label: "live" },
    ],
  };
}

/**
 * The `merge_requirement` row (`none`, `studio_approval` or `reviews:<N>`): read-only for now, so
 * the kernel's value is shown as it stands, "not set" when there is none (the kernel ships no
 * default) and with its provenance ("proposed" / "set by owner") like every other row. Its
 * editor text row is a later item's.
 */
export function mergeRequirementPolicyRow(playbook: PlaybookListing): PolicyRow<"merge_requirement"> {
  return {
    field: "merge_requirement",
    label: "Merge requirement",
    name: "merge requirement",
    shown: playbook.merge_requirement ?? "not set",
    unset: playbook.merge_requirement === null,
    setBy: playbook.merge_requirement_set_by,
    mono: true,
    draft: playbook.merge_requirement ?? "",
    hint: "none, studio_approval or reviews:N; once set it is changed, never cleared",
    options: null,
  };
}

/** 28l: what a playbook whose PR claim is off means for its runs. */
export const PR_CLAIM_OFF_TEXT =
  "Off: Loomwright skips its PR claim for this playbook's runs, so another agent draining the same repo could overlap with Studio's drain.";

/** 28l: what a playbook whose PR claim is on means for its runs, with the GitHub App connector. */
export const PR_CLAIM_ON_TEXT =
  "On: Loomwright's PR claim applies. With the GitHub App connector, Studio's bot is not yet counted as a holder (that needs Loomwright's trusted bots), so its drains will park claim_unreadable.";

/** A playbook's PR claim as the kernel reads it: `on` only for exactly `on`; unset (a playbook from before 28l included) reads `off`. */
export function prClaimOf(playbook: Pick<PlaybookListing, "pr_claim">): "off" | "on" {
  return playbook.pr_claim === "on" ? "on" : "off";
}

/** The words for the playbook's PR claim as it stands: `PR_CLAIM_OFF_TEXT` or `PR_CLAIM_ON_TEXT`. */
export function prClaimText(playbook: Pick<PlaybookListing, "pr_claim">): string {
  return prClaimOf(playbook) === "on" ? PR_CLAIM_ON_TEXT : PR_CLAIM_OFF_TEXT;
}

/**
 * The `pr_claim` row (28l): `off` or `on`, both selectable. Unset reads `off` (the kernel's reading), with no
 * provenance; a set value shows who set it like every other row. Once set it is changed, never cleared. The hint
 * names what each value means, so the owner reads the overlap risk and the `claim_unreadable` park before choosing.
 */
export function prClaimPolicyRow(playbook: PlaybookListing): PolicyRow<"pr_claim"> {
  const value = prClaimOf(playbook);
  const setBy = playbook.pr_claim_set_by ?? null;
  return {
    field: "pr_claim",
    label: "PR claim",
    name: "PR claim",
    shown: value,
    unset: playbook.pr_claim === null || playbook.pr_claim === undefined,
    setBy,
    mono: false,
    draft: value,
    hint: `${PR_CLAIM_OFF_TEXT} ${PR_CLAIM_ON_TEXT}`,
    options: [
      { value: "off", label: "off" },
      { value: "on", label: "on" },
    ],
  };
}

export interface PolicyEditorProps {
  /** What the owner had typed when they left this editor open (D191); without it the row's own value. */
  readonly typed?: string | undefined;
  /** Told of each change, so the screen can keep it. */
  readonly onTyped?: (value: string) => void;
  readonly row: PolicyRow;
  /** This editor's Set is pending. */
  readonly busy: boolean;
  /** A write is pending: the editor stays as it is (text, Set, Cancel, Escape) until it answers. */
  readonly held: boolean;
  readonly onConfirm: (value: string) => void;
  readonly onCancel: () => void;
}

/**
 * A row's inline editor: a select row (Priority, Mode) a select, the others a
 * text field, then Set and Cancel on one line, and the hint on its own line
 * under them, so a hint never moves the controls. Enter submits (the form's
 * submit path carries the caller's guard); Escape cancels. While held, nothing
 * in it changes, so a pending Set always answers the editor, and the text, that
 * sent it.
 */
export function PolicyEditor({ row, busy, held, onConfirm, onCancel, typed, onTyped }: PolicyEditorProps) {
  const [value, setText] = useState(typed ?? row.draft);
  const setValue = (next: string): void => {
    setText(next);
    onTyped?.(next);
  };
  const hintId = useId();
  const label = `New ${row.name}`;
  return (
    <form
      className="policy-edit"
      aria-label={`Set ${row.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        // Enter in the field submits too, so the guard sits on this path, not only on the button.
        onConfirm(value);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (!held) onCancel();
      }}
    >
      <div className="policy-edit-controls">
        {row.options !== null ? (
          <SelectField
            label={label}
            aria-label={label}
            aria-disabled={held ? "true" : undefined}
            aria-describedby={row.hint === null ? undefined : hintId}
            value={value}
            onChange={(event) => {
              if (!held) setValue(event.target.value);
            }}
            autoFocus
          >
            {row.options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </SelectField>
        ) : (
          <TextField
            label={label}
            aria-label={label}
            aria-describedby={hintId}
            value={value}
            onChange={(event) => {
              if (!held) setValue(event.target.value);
            }}
            readOnly={held}
            autoFocus
          />
        )}
        <Button variant="primary" size="standalone" type="submit" aria-label={`Set ${row.name}`} loading={busy} disabled={held && !busy}>
          Set
        </Button>
        <Button variant="ghost" size="standalone" onClick={onCancel} disabled={held}>
          Cancel
        </Button>
      </div>
      {row.hint === null ? null : (
        <p className="policy-edit-hint" id={hintId}>
          {row.hint}
        </p>
      )}
    </form>
  );
}
