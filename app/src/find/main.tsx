// The entry of Find's box. Its page is `find.html`, its bridge `electron/find-preload.ts`.
import { createRoot } from "react-dom/client";
import "../styles/tokens.css";
import "./find.css";
import { FindBox } from "./FindBox";
import type { FindBridge } from "./bridge";

const root = document.getElementById("root");
const { find } = window as unknown as { readonly find?: FindBridge };
if (root === null || find === undefined) throw new Error("find.html is only for the box of Find");
createRoot(root).render(<FindBox find={find} />);
