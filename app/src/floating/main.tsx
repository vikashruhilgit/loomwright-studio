// The floating window's entry. It draws what the main process tells it, and nothing before that.
import { createRoot } from "react-dom/client";
import "../styles/tokens.css";
import "../shell/talk.css";
import "./floating.css";
import { FloatingWright } from "./FloatingWright";
import type { FloatingPage } from "./shape";

declare global {
  interface Window {
    readonly floating: FloatingPage;
  }
}

const place = document.getElementById("root");
if (place === null) throw new Error("floating.html has no #root");
const root = createRoot(place);
window.floating.onView((view) => root.render(<FloatingWright view={view} page={window.floating} />));
