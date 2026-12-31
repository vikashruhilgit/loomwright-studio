// D135: the Requirements tab's calls to the kernel (`kernel/src/console/requirements.ts`), typed over `send`. The
// writes start or continue a `/product-owner` session in the owner's name; the kernel refuses them to a session.
// The session's questions and held steps are answered through the existing approval routes (the chat's cards).
import type {
  RequirementCloseDraftsBody,
  RequirementCloseDraftsResponse,
  RequirementFileResponse,
  RequirementMarkDoneResponse,
  RequirementPlace,
  RequirementThreadCloseResponse,
  RequirementThreadResponse,
  RequirementThreadStartBody,
  RequirementTurnResponse,
  RequirementsResponse,
  SessionControlResponse,
  StudioBridge,
} from "../../api/contract";
import type { Reply } from "../schedules/model";
import { send } from "./cockpit-api";

export const readRequirements = (api: StudioBridge, id: number): Promise<Reply<RequirementsResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/requirements", params: { id } });

export const readRequirementFile = (api: StudioBridge, id: number, path: string, place: RequirementPlace): Promise<Reply<RequirementFileResponse>> =>
  send(api, { method: "GET", path: "/loomwright/workspaces/:id/requirements/file", params: { id }, query: { path, place } });

export const startRequirementThread = (api: StudioBridge, id: number, body: RequirementThreadStartBody): Promise<Reply<RequirementTurnResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/requirements/threads", params: { id }, body });

export const readRequirementThread = (api: StudioBridge, thread: number): Promise<Reply<RequirementThreadResponse>> =>
  send(api, { method: "GET", path: "/loomwright/requirement-threads/:id", params: { id: thread } });

export const replyRequirementThread = (api: StudioBridge, thread: number, text: string): Promise<Reply<RequirementTurnResponse>> =>
  send(api, { method: "POST", path: "/loomwright/requirement-threads/:id/turns", params: { id: thread }, body: { text } });

export const closeRequirementThread = (api: StudioBridge, thread: number): Promise<Reply<RequirementThreadCloseResponse>> =>
  send(api, { method: "POST", path: "/loomwright/requirement-threads/:id/close", params: { id: thread } });

/** The owner opens a closed one again. Nothing starts until they write. */
export const reopenRequirementThread = (api: StudioBridge, thread: number): Promise<Reply<RequirementThreadCloseResponse>> =>
  send(api, { method: "POST", path: "/loomwright/requirement-threads/:id/reopen", params: { id: thread } });

/** D195: close the drafts this conversation's published requirements cover. Answers at once; the page's read shows the rest. */
export const closeThreadDrafts = (api: StudioBridge, thread: number, body: RequirementCloseDraftsBody): Promise<Reply<RequirementCloseDraftsResponse>> =>
  send(api, { method: "POST", path: "/loomwright/requirement-threads/:id/close-drafts", params: { id: thread }, body });

/** D322: Loomwright marks the item done, with merged PR `pr` as the evidence. */
export const markRequirementDone = (api: StudioBridge, id: number, body: { readonly path: string; readonly pr: number }): Promise<Reply<RequirementMarkDoneResponse>> =>
  send(api, { method: "POST", path: "/loomwright/workspaces/:id/requirements/mark-done", params: { id }, body });

/** The session manager's own Stop of the running turn's session. */
export const stopRequirementTurn = (api: StudioBridge, session: number): Promise<Reply<SessionControlResponse>> =>
  send(api, { method: "POST", path: "/sessions/:id/stop", params: { id: session } });
