// The field-level edit (phase 7 item 04). The mockup's batched "Save as vN+1" does
// not match the kernel: the owner's only write, `POST /playbooks/:id/set`, takes ONE
// field per call and writes one version per call. So each field has its own Set, and
// a Set sends exactly one `{field, value}`. Name, intent and effort have no owner
// write route (DESIGN.md open point 6), so they are shown read-only with a pointer
// to Edit in English.
//
// Nothing shown changes until the kernel answers: the values are the live store's, a
// Set's answer refetches them, and there is no optimistic update. While a Set is
// pending the editor keeps its text (the shared `PolicyEditor`'s `held`). A refusal
// shows under that field in the kernel's own words and code. The version named is
// always the one the kernel answered with, never a predicted "vN+1".
//
// Mode is the one field whose Set can ask first: `live` sends outward calls through the approval gate,
// so a Set of `live` opens the shared Dialog and only its primary action sends (one `/set`);
// Cancel closes it and sends nothing. `draft` sends at once, as every other field does.
import type { ReactNode } from "react";
import { FailureLine } from "../../components/Failure/Failure";
import type { FailureReport } from "../../components/Failure/failure-model";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { PlaybookChangeResponse, PlaybookListing } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { type KernelPolicyField, type PolicyRow, PolicyEditor, modePolicyRow, policyRows, prClaimPolicyRow } from "../../components/PlaybookPolicy/PlaybookPolicy";
import { focusLost } from "../chat/model";
import type { WriteOutcome } from "../chat/model";
import { type PlaybookActions, PlaybookCrumb, SetBy } from "./parts";
import { PLAYBOOKS_TEST_IDS as IDS, DRAFT_AGAIN_TEXT, LIVE_EXPLANATION, NOT_SET, dedupeText, isOn, limitText, safe, safeBlock, valueOrNotSet, wentOffline } from "./model";
import { useDraft, useKept } from "../../shell/navigation";

/** What a read-only field says about changing it. */
export const READ_ONLY_HINT = "Change this with Edit in English";

export interface PlaybookEditProps {
  readonly playbook: PlaybookListing;
  readonly actions: PlaybookActions;
  /** One field's Set, through the screen's guard; `undefined` when the guard dropped it. */
  readonly onSet: (playbook: PlaybookListing, field: KernelPolicyField, value: string) => Promise<WriteOutcome<PlaybookChangeResponse> | undefined>;
  readonly onBack: () => void;
  /** What happens at its tokens a day (D327), under that row. */
  readonly atLimit?: ReactNode;
}

type ReadOnlyKey = "name" | "intent" | "effort";

type EditRow =
  | { readonly kind: "settable"; readonly row: PolicyRow }
  | { readonly kind: "readonly"; readonly key: ReadOnlyKey; readonly label: string; readonly shown: string; readonly setBy: string | null; readonly block: boolean };

/** The eight fields of the mockup, in its order, then the PR claim (28l). Six are settable; name, intent and effort are not. */
function rowsOf(playbook: PlaybookListing): readonly EditRow[] {
  const byField = new Map(policyRows(playbook).map((row) => [row.field, row] as const));
  const settable = (field: "dedupe_key" | "priority" | "model" | "token_limit"): EditRow => {
    const row = byField.get(field) as PolicyRow;
    // The shared editor's rows show the stored values as the kernel keeps them (a dedupe key as a JSON list, a limit unseparated); this view shows them as the rest of the screen does.
    if (field === "dedupe_key") return { kind: "settable", row: { ...row, shown: dedupeText(playbook.dedupe_key_spec) } };
    if (field === "token_limit") return { kind: "settable", row: { ...row, shown: limitText(playbook.token_limit_per_day) } };
    return { kind: "settable", row };
  };
  return [
    { kind: "readonly", key: "name", label: "Name", shown: safe(playbook.name), setBy: null, block: false },
    { kind: "readonly", key: "intent", label: "Intent", shown: safeBlock(playbook.intent), setBy: null, block: true },
    settable("dedupe_key"),
    settable("priority"),
    settable("model"),
    { kind: "readonly", key: "effort", label: "Effort", shown: valueOrNotSet(playbook.effort), setBy: playbook.effort_set_by, block: false },
    settable("token_limit"),
    { kind: "settable", row: modePolicyRow(playbook) },
    // 28l: whether its runs use Loomwright's PR claim; Set sends `off` or `on` at once (no confirm: neither sends anything outward).
    { kind: "settable", row: prClaimPolicyRow(playbook) },
  ];
}

/** What is typed in this playbook's field editors and not set yet, each under its own field. */
type Typed = Readonly<Partial<Record<KernelPolicyField, string>>>;
const NOTHING_TYPED: Typed = Object.freeze({});

/** `typed` without `field`'s words; the shared empty value once none are left, which is what forgets the draft. */
function withoutField(typed: Typed, field: KernelPolicyField): Typed {
  if (typed[field] === undefined) return typed;
  const { [field]: _gone, ...rest } = typed;
  return Object.keys(rest).length === 0 ? NOTHING_TYPED : rest;
}

interface FieldNote {
  readonly field: KernelPolicyField;
  readonly tone: "danger" | "ok";
  readonly text: string;
  readonly report?: FailureReport;
}

/** The kernel's answer to a changed Set, in words: the version it answered with, and a draft again when it says so. */
function savedText(label: string, answer: PlaybookChangeResponse, wasOn: boolean): string {
  if (!answer.changed) return `No change: ${label} already reads that, so the kernel wrote no version (still v${answer.playbook.version}).`;
  const draftAgain = wentOffline(wasOn, answer) ? DRAFT_AGAIN_TEXT : "";
  const mirror = answer.mirror_error === undefined ? "" : ` The playbook's mirror file could not be written: ${safe(answer.mirror_error)}`;
  return `${label}: saved as v${answer.playbook.version}.${draftAgain}${mirror}`;
}

export function PlaybookEdit({ playbook, actions, onSet, onBack, atLimit }: PlaybookEditProps) {
  const [editing, setEditing] = useKept<KernelPolicyField | null>(`playbook-edit:${playbook.id}:field`, null);
  // The words outlive the step and the open editor: only Cancel or an accepted Set of their own field forgets them.
  const [typed, setTyped] = useDraft<Typed>(`playbook-edit:${playbook.id}:typed`, NOTHING_TYPED);
  const [note, setNote] = useState<FieldNote | null>(null);
  const [busy, setBusy] = useState<KernelPolicyField | null>(null);
  // The row whose Set of `live` is waiting on the owner's confirm; nothing is sent while it is.
  const [liveAsk, setLiveAsk] = useState<PolicyRow | null>(null);
  const editRefs = useRef(new Map<KernelPolicyField, HTMLButtonElement>());
  // Opening or closing an editor unmounts the focused control: say where focus goes.
  const focusAfter = useRef<KernelPolicyField | null>(null);
  useLayoutEffect(() => {
    const target = focusAfter.current;
    if (target === null) return;
    focusAfter.current = null;
    if (!focusLost()) return;
    editRefs.current.get(target)?.focus();
  }, [editing]);
  const on = isOn(playbook);

  // Set while this editor's own Set is pending (Enter in the field submits too) is dropped here, before it can touch `busy`:
  // the screen's guard would drop it as well, but its `undefined` answer would then clear the first Set's busy state early.
  const sending = useRef(false);
  const confirm = async (row: PolicyRow, value: string): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(row.field);
    let outcome: WriteOutcome<PlaybookChangeResponse> | undefined;
    try {
      outcome = await onSet(playbook, row.field, value);
    } finally {
      sending.current = false;
      setBusy(null);
    }
    // Dropped by the guard: an earlier Set is still pending, and its answer is the one to show.
    if (outcome === undefined) return;
    if (!outcome.ok) {
      // The editor stays open with the owner's text, under the kernel's words.
      setNote({ field: row.field, tone: "danger", text: outcome.text, report: outcome.failure.report });
      return;
    }
    setNote({ field: row.field, tone: "ok", text: savedText(row.label, outcome.body, on) });
    focusAfter.current = row.field;
    // Words typed since (the owner left, came back and went on) are not the ones this Set sent.
    setTyped((now) => (now[row.field] === value ? withoutField(now, row.field) : now));
    setEditing(null);
  };

  const cancel = (field: KernelPolicyField): void => {
    focusAfter.current = field;
    setNote((current) => (current?.field === field ? null : current));
    setTyped((now) => withoutField(now, field));
    setEditing(null);
  };

  return (
    <div
      className="pb-main"
      data-testid={IDS.edit}
      data-playbook={playbook.id}
      onKeyDown={(event) => {
        // The editor's own Escape stops here; one that reaches this line has no editor open.
        if (event.key === "Escape" && editing === null && !event.defaultPrevented) onBack();
      }}
    >
      <PlaybookCrumb parent="Playbook" current={safe(playbook.name)} onBack={onBack} />
      <div className="pb-head">
        <h2>Edit fields</h2>
        <Badge>{`v${playbook.version} now`}</Badge>
        <span className="pb-cap pb-mono">{safe(playbook.slug)}</span>
      </div>
      <div className="pb-edit-note">
        <p>Each field is set on its own. Set sends that one field and writes at most one new version; a value that did not change writes none.</p>
        {on ? <p>Any change makes this playbook a draft again, as the kernel does. Turn it on once you have read the new version.</p> : null}
      </div>
      <dl className="pb-rows">
        {rowsOf(playbook).map((entry) => {
          if (entry.kind === "readonly") {
            return (
              <div className="pb-row" key={entry.key} data-testid={IDS.field} data-field={entry.key} data-readonly="true">
                <dt>{entry.label}</dt>
                <dd>
                  <span className="pb-value">
                    <span className={entry.block ? "pb-text" : undefined}>{entry.shown}</span>
                    <SetBy setBy={entry.shown === NOT_SET ? null : entry.setBy} />
                  </span>
                  <span className="pb-hint">{READ_ONLY_HINT}</span>
                </dd>
              </div>
            );
          }
          const { row } = entry;
          const fieldNote = note?.field === row.field ? note : null;
          const heldElsewhere = (actions.pending !== null || busy !== null) && busy !== row.field;
          return (
            <Fragment key={row.field}>
              <div className="pb-row" data-testid={IDS.field} data-field={row.field} data-editing={editing === row.field ? "true" : undefined}>
                <dt>{row.label}</dt>
                <dd>
                  {editing === row.field ? (
                    <PolicyEditor row={row} typed={typed[row.field]} onTyped={(value) => setTyped((now) => ({ ...now, [row.field]: value }))} busy={busy === row.field} held={busy !== null} onConfirm={(value) => {
                        // A held editor still submits: no second dialog while a Set is in flight (confirm's own guard would drop its Set).
                        if (row.field === "mode" && value === "live") {
                          if (busy === null && !sending.current) setLiveAsk(row);
                          return;
                        }
                        void confirm(row, value);
                      }} onCancel={() => cancel(row.field)} />
                  ) : (
                    <span className="pb-value">
                      <span className={row.mono ? "pb-mono" : undefined}>{safe(row.shown)}</span>
                      <SetBy setBy={row.unset ? null : row.setBy} />
                      <Button
                        variant="ghost"
                        size="row"
                        data-testid={IDS.fieldEdit}
                        aria-label={`Edit ${row.name}`}
                        disabled={actions.offline || heldElsewhere}
                        ref={(el) => {
                          if (el === null) editRefs.current.delete(row.field);
                          else editRefs.current.set(row.field, el);
                        }}
                        onClick={() => {
                          setNote((current) => (current?.field === row.field ? null : current));
                          setEditing(row.field);
                        }}
                      >
                        Edit
                      </Button>
                    </span>
                  )}
                  {row.field === "token_limit" ? atLimit : null}
                  {fieldNote === null ? null : (
                    <FailureLine report={fieldNote.report}>
                      <p
                        className={fieldNote.tone === "danger" ? "pb-field-refusal" : "pb-hint"}
                        role={fieldNote.tone === "danger" ? "alert" : "status"}
                        data-testid={fieldNote.tone === "danger" ? IDS.fieldRefusal : IDS.fieldStatus}
                      >
                        {fieldNote.text}
                      </p>
                    </FailureLine>
                  )}
                </dd>
              </div>
            </Fragment>
          );
        })}
      </dl>
      {liveAsk === null ? null : (
        <Dialog
          kind="decision"
          title={`Turn on live mode for “${safe(playbook.name)}”?`}
          description={LIVE_EXPLANATION}
          action={{
            label: "Set live",
            onAction: () => {
              const row = liveAsk;
              setLiveAsk(null);
              void confirm(row, "live");
            },
          }}
          onCancel={() => setLiveAsk(null)}
        />
      )}
    </div>
  );
}
