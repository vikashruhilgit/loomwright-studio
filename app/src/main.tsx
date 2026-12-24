// The renderer's entry: the design tokens, the shell's styles, then the shell.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/app.css";
import { App } from "./App";
import { watchWindowForLoaders } from "./components/Loader/motion";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
watchWindowForLoaders();
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
