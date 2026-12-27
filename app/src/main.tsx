// The renderer's entry: the design tokens, the shell's styles, then the shell.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/app.css";
import { App } from "./App";
import { getBridge } from "./api/bridge";
import { createFailureLog, installFailureLog } from "./components/Failure/failure-log";
import { watchWindowForLoaders } from "./components/Loader/motion";
import { liveStoreFor } from "./store/react";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
watchWindowForLoaders();
// D240: every failure the owner is shown is kept; what a dead kernel couldn't take goes once it answers again.
const failures = createFailureLog(getBridge());
installFailureLog(failures);
liveStoreFor(getBridge()).subscribe(() => {
  if (liveStoreFor(getBridge()).getSnapshot().connection.state === "live") void failures.flush();
});
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
