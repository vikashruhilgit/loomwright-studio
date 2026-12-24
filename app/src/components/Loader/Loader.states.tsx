// Every loader state its README and preview.html show, for unit tests and the component gallery.
import type { ReactElement } from "react";
import { Button } from "../Button/Button";
import { LargeLoader, Loader, Loading, LoadingLine, LoadingSpot, SkeletonLines } from "./Loader";

const row = { display: "flex", gap: "var(--space-4)", alignItems: "center", flexWrap: "wrap" } as const;
const panel = { width: 420, maxWidth: "100%" } as const;

export const states: ReadonlyArray<{ readonly id: string; readonly title: string; readonly render: () => ReactElement }> = [
  {
    id: "small",
    title: "Travelling twist, small: alone, in a button, beside a line",
    render: () => (
      <div style={row}>
        <Loader />
        <Loader size={16} />
        <Button loading>Refresh</Button>
        <Button variant="primary" loading>
          Save
        </Button>
        <LoadingLine text="Reading its lanes…" />
      </div>
    ),
  },
  {
    id: "spot",
    title: "Travelling twist, small, in the place of a link that is not read yet",
    render: () => (
      <div style={{ ...row, justifyContent: "space-between" }}>
        <span>Running now</span>
        <LoadingSpot text="Reading lanes…">
          <a href="#">Lanes</a>
        </LoadingSpot>
      </div>
    ),
  },
  ...(["rows", "cards", "text"] as const).map((shape) => ({
    id: `section-${shape}`,
    title: `A section's skeleton: ${shape}`,
    render: () => (
      <div style={panel}>
        <Loading text="Reading the runs…">
          <SkeletonLines shape={shape} />
        </Loading>
      </div>
    ),
  })),
  {
    id: "large",
    title: "Running light, large: Studio is starting, or a whole screen is loading",
    render: () => <LargeLoader text="Connecting to the kernel…" />,
  },
];
