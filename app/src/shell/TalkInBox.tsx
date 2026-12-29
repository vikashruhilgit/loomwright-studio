// Talk in Wright's message box (D279): it starts the same talk as the title bar and the bottom bar (`TalkView.tsx`). It
// shows only while a talk can start from here: never where Studio can't talk (`api.talk` is missing, as on Windows), and
// not during a talk, whose own strip then holds every control.
import { useSyncExternalStore } from "react";
import type { StudioBridge } from "../api/contract";
import { Button } from "../components/Button/Button";
import { Glyph } from "../components/Glyph";
import { talkOf } from "./TalkView";

export function TalkInBox({ api }: { readonly api: StudioBridge }) {
  return api.talk === undefined ? null : <Start api={api} />;
}

function Start({ api }: { readonly api: StudioBridge }) {
  const talk = talkOf(api);
  const off = useSyncExternalStore(talk.subscribe, () => talk.snapshot().phase === "off");
  if (!off) return null;
  return (
    <Button
      size="row"
      className="composer-tool"
      aria-label="Talk"
      title="Talk to Wright"
      icon={
        <Glyph className="talk-glyph">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
        </Glyph>
      }
      onClick={() => void talk.start()}
    >
      Talk
    </Button>
  );
}
