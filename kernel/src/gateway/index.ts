// The `gateway` feature (D77, build 2): the messaging gateway's channel-agnostic core. It carries every decision that
// waits for the owner (approval cards, run and lane questions, scope holds, the away ask) to the chat channels the owner
// connects, and applies an answer from there through the same `decideApproval` the owner's API route calls. Its parts:
// one due work (a pass started off the tick: inbound, reconcile, outbound), the owner's `/gateway` routes, and no tool
// (no session gets a gateway tool or token, §8). With no channel adapter registered it does nothing (invariant 5); the
// shipped daemon registers Telegram's (build 3, `./telegram/`), which does nothing until the owner stores a token and
// pairs a chat. Slack is build 5. No LLM anywhere (invariant 2).
//
// The `studio` CLI loads this through the feature registry, so it imports no Agent SDK (pinned by
// `kernel/test/feature-seams.test.ts`).
import type { FeatureContribution } from "../features/contribution.js";
import { gatewayDueWork } from "./gateway.js";
import { gatewayRoutes } from "./routes.js";

export const gatewayContribution: FeatureContribution = Object.freeze({
  name: "gateway",
  routes: gatewayRoutes,
  dueWork: Object.freeze([gatewayDueWork]),
});

export { CARD_KINDS, TEXT_ONLY_KINDS, approvalCard, awayCard, cardKindOf, cardOf, escalationOf, liveAwayAsk, managerAnswersFirst, outcomeCard } from "./cards.js";
export type { Card, CardChoice, CardKind, ChoiceCard, OutcomeCard, QuestionCard, TextCard } from "./cards.js";
export { CLOSING_RETRY_MS, MIN_SEND_GAP_MS, REMOTE_SEEN_EVERY_MS, dueRefs, gatewayAdapterOf, gatewayDueWork, registerGateway, runGatewayPass, setRemoteMode } from "./gateway.js";
export type { GatewayDeps } from "./gateway.js";
export { CHANNEL_STATUSES, MESSAGE_STATES, getChannel, listChannels, messagesOf, pinChannel, setChannelStatus, setTextMode, unpinChannel } from "./ledger.js";
export { PAIRING_TTL_MS, cancelPairing, pairingPendingUntil, redeemPairing, startPairing } from "./pairing.js";
export type { ChannelRow, MessageRow, MessageState } from "./ledger.js";
export { EMPTY_DRAFT, MESSAGE_LIMIT, OPEN_IN_STUDIO, renderClosed, renderMessage, rolesOf } from "./render.js";
export type { Draft, GatewayAction, Rendered } from "./render.js";
export { gatewayRoutes, isGatewayWrite } from "./routes.js";
export { DEFAULT_GATEWAY_SETTINGS, GATEWAY_SETTINGS_FILE, MAX_SEND_AFTER_MINUTES, readGatewaySettings } from "./settings.js";
export type { GatewaySettings } from "./settings.js";
export { EditRefusedError } from "./types.js";
export type { GatewayAdapter, InboundPress, InboundSender, InboundText, InboundUnsupported, InboundUpdate, OwnerTextSink, RenderedButton, RenderedMessage } from "./types.js";
